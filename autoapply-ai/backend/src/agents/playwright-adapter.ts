import { chromium, Browser, BrowserContext, Page } from 'playwright';
import { v4 as uuid } from 'uuid';
import * as path from 'path';
import { AgentAdapter, AgentContext } from './adapter';
import { ApplicationResult, ApplicationStatus, CandidateProfile, FlowMode } from '../types';
import { fillFormFields, fillLinkedInEasyApplyStep, FillResult } from './autofill';
import { config } from '../config';

function now() { return new Date().toISOString(); }

// ── Provider URL builders ──
function buildSearchUrl(provider: string, role: string, location: string): string {
  const r = encodeURIComponent(role);
  const l = encodeURIComponent(location);
  switch (provider) {
    case 'linkedin':
      return `https://www.linkedin.com/jobs/search/?keywords=${r}&location=${l}&f_AL=true`;
    case 'indeed':
      return `https://www.indeed.com/jobs?q=${r}&l=${l}`;
    case 'greenhouse':
      return `https://boards.greenhouse.io/search?q=${r}`;
    default:
      return `https://www.google.com/search?q=${r}+jobs+${l}`;
  }
}

// ── Retry helper ──
async function retry<T>(fn: () => Promise<T>, attempts = 3, delayMs = 500): Promise<T> {
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); } catch (e) {
      if (i === attempts - 1) throw e;
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
  throw new Error('retry exhausted');
}

// ── Safe click helper ──
async function safeClick(page: Page, selectors: string[], timeout = 3000): Promise<boolean> {
  for (const sel of selectors) {
    try {
      const el = page.locator(sel).first();
      if (await el.isVisible({ timeout: Math.min(timeout, 1500) }).catch(() => false)) {
        await el.click({ timeout });
        return true;
      }
    } catch {}
  }
  return false;
}

// ── Wait for any selector ──
async function waitForAny(page: Page, selectors: string[], timeout = 5000): Promise<string | null> {
  try {
    const result = await Promise.race([
      ...selectors.map(async sel => {
        await page.locator(sel).first().waitFor({ state: 'visible', timeout });
        return sel;
      }),
      new Promise<null>(r => setTimeout(() => r(null), timeout)),
    ]);
    return result;
  } catch { return null; }
}

export class PlaywrightAgentAdapter implements AgentAdapter {
  name = 'playwright';

  isAvailable(): boolean {
    try { require.resolve('playwright'); return true; }
    catch { return false; }
  }

  async execute(ctx: AgentContext): Promise<void> {
    const { provider } = ctx;
    switch (provider) {
      case 'linkedin': return this.executeLinkedIn(ctx);
      case 'indeed': return this.executeIndeed(ctx);
      case 'greenhouse': return this.executeGreenhouse(ctx);
      case 'lever': return this.executeGeneric(ctx); // Lever uses generic flow
      default: return this.executeGeneric(ctx);
    }
  }

  // ═══════════════════════════════════════════════════
  // ██ LINKEDIN PROVIDER
  // ═══════════════════════════════════════════════════
  private async executeLinkedIn(ctx: AgentContext): Promise<void> {
    const {
      runId, role, location, maxApplications, headless, flowMode,
      candidateProfile, onLog, onResult, onStep, onBrowserState,
      onJobProgress, onStatusChange, isCancelled,
    } = ctx;
    const exploreMode = flowMode === 'explore';
    const rateDelay = ctx.rateDelay || 0;

    const log = (msg: string, level: 'info' | 'warn' | 'error' = 'info') =>
      onLog({ timestamp: now(), level, message: msg });

    let browser: Browser | null = null;
    let context: BrowserContext | null = null;

    try {
      // ── Step 1: Launch browser ──
      onStep('Launching Browser', 'active', headless ? 'Headless mode' : 'Visible mode');
      onBrowserState('launching');
      log(`Launching Chromium (${headless ? 'headless' : 'visible'} mode)`);

      browser = await chromium.launch({
        headless,
        args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
        slowMo: headless ? 0 : 80,
      });
      context = await browser.newContext({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        viewport: { width: 1366, height: 900 },
        locale: 'en-US',
      });
      const page = await context.newPage();
      onBrowserState('open');
      onStep('Launching Browser', 'completed');

      // ── Step 2: Navigate to LinkedIn Jobs search ──
      const searchUrl = buildSearchUrl('linkedin', role, location);
      onStep('Navigating to LinkedIn Jobs', 'active', searchUrl);
      log(`Navigating to: ${searchUrl}`);
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(2000);
      log(`Landed on: ${page.url()}`);

      // ── Step 3: Detect login requirement ──
      const needsLogin = await this.detectLinkedInLogin(page);
      if (needsLogin) {
        onStep('Login Required', 'active', 'Please log into LinkedIn in the browser window');
        log('⚠ Login required — please log into LinkedIn in the opened browser window');
        onBrowserState('awaiting_login');
        onStatusChange('WAITING_FOR_LOGIN');

        // Wait for login (poll every 3s for up to 5 minutes)
        const loginSuccess = await this.waitForLinkedInLogin(page, log);

        if (!loginSuccess) {
          onStep('Login Required', 'failed', 'Login timeout — could not detect successful login');
          log('Login wait timed out after 5 minutes', 'error');
          throw new Error('Login timeout — user did not complete login within 5 minutes');
        }

        onStep('Login Confirmed', 'completed', 'Successfully logged in');
        log('✓ Login detected. Resuming automation.');
        onBrowserState('open');
        onStatusChange('RUNNING');

        // Re-navigate to job search after login
        log('Navigating back to job search after login...');
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(3000);
      } else {
        log('Already logged in — proceeding to collect jobs');
        // Even when already logged in, LinkedIn may redirect. Re-check the URL.
        const afterUrl = page.url();
        if (!afterUrl.includes('/jobs/search')) {
          log(`URL is not on job search (${afterUrl}), re-navigating...`);
          await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
          await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
          await page.waitForTimeout(3000);
        }
      }
      onStep('Navigating to LinkedIn Jobs', 'completed');

      // ── Step 4: Collect job listings ──
      onStep('Collecting Job Listings', 'active', `Searching for up to ${maxApplications} jobs`);
      log('Scanning job listings...');

      const jobs = await this.collectLinkedInJobs(page, maxApplications, log);
      log(`Found ${jobs.length} job listings`);
      onStep('Collecting Job Listings', 'completed', `${jobs.length} jobs found`);

      if (jobs.length === 0) {
        log('No job listings found on this page', 'warn');
        onStep('No Jobs Found', 'failed', 'Could not find job listings');
        return;
      }

      // ── Step 5: Process each job ──
      for (let i = 0; i < Math.min(jobs.length, maxApplications); i++) {
        if (isCancelled()) {
          log('Run cancelled by user');
          onStep('Cancelled', 'skipped', 'User cancelled the run');
          break;
        }

        const job = jobs[i];
        onJobProgress(i + 1, Math.min(jobs.length, maxApplications), job.title, job.company);

        const stepLabel = `Job ${i + 1}: ${job.title} at ${job.company}`;
        onStep(stepLabel, 'active', 'Processing...');
        log(`[${i + 1}/${Math.min(jobs.length, maxApplications)}] Processing: ${job.title} at ${job.company}`);

        try {
          const result = await this.processLinkedInJob(
            page, job, i, runId, exploreMode, candidateProfile, log
          );
          onResult(result);
          const finalState = result.status === 'FAILED' ? 'failed' as const :
                            result.status === 'SKIPPED' ? 'skipped' as const : 'completed' as const;
          onStep(stepLabel, finalState, `${result.status}: ${result.actionTaken}`);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'Unknown error';
          log(`Failed to process job ${i + 1}: ${errMsg}`, 'error');
          onResult({
            id: uuid(), runId, timestamp: now(), provider: 'linkedin',
            company: job.company, role: job.title, location: job.location || location,
            jobUrl: job.url || page.url(), status: 'FAILED',
            actionTaken: 'Error during processing', notes: errMsg,
          });
          onStep(stepLabel, 'failed', errMsg);
        }

        // Brief pause between jobs + rateDelay
        const delay = Math.max(1500, rateDelay * 1000) + Math.random() * 1500;
        await page.waitForTimeout(delay);
      }

      log('LinkedIn job processing complete');
    } finally {
      if (!ctx.headless) {
        // In visible mode, wait a moment before closing so user can see final state
        await new Promise(r => setTimeout(r, 3000));
      }
      if (context) await context.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
      onBrowserState('closed');
    }
  }

  // ── LinkedIn: Detect login ──
  private async detectLinkedInLogin(page: Page): Promise<boolean> {
    const url = page.url();
    if (url.includes('/login') || url.includes('/authwall') || url.includes('/checkpoint')) {
      return true;
    }
    // Check for sign-in prompts on the page
    const signInBtn = page.locator('a[href*="login"], a[href*="signin"], button:has-text("Sign in"), .authwall');
    const hasSignIn = await signInBtn.first().isVisible({ timeout: 2000 }).catch(() => false);
    // Also check if the main feed/job content is missing
    const hasContent = await page.locator('.jobs-search-results, .scaffold-layout, .jobs-search__results-list').first().isVisible({ timeout: 2000 }).catch(() => false);
    return hasSignIn && !hasContent;
  }

  // ── LinkedIn: Wait for login ──
  private async waitForLinkedInLogin(page: Page, log: (msg: string) => void): Promise<boolean> {
    const MAX_WAIT = 5 * 60 * 1000; // 5 minutes
    const POLL_INTERVAL = 3000;
    const start = Date.now();

    while (Date.now() - start < MAX_WAIT) {
      await new Promise(r => setTimeout(r, POLL_INTERVAL));

      const url = page.url();
      // Check if we're on the feed, jobs page, or any authenticated page
      const isLoggedIn = (
        url.includes('/feed') ||
        url.includes('/jobs') ||
        url.includes('/mynetwork') ||
        url.includes('/in/') ||
        url.includes('/messaging')
      ) && !url.includes('/login') && !url.includes('/authwall');

      if (isLoggedIn) {
        return true;
      }

      // Also check for authenticated DOM elements
      const hasNav = await page.locator('#global-nav, .global-nav, nav.global-nav__nav').first()
        .isVisible({ timeout: 1000 }).catch(() => false);
      if (hasNav) {
        return true;
      }

      const elapsed = Math.round((Date.now() - start) / 1000);
      if (elapsed % 15 === 0) {
        log(`Still waiting for login... (${elapsed}s elapsed)`);
      }
    }

    return false;
  }

  // ── LinkedIn: Collect job cards ──
  private async collectLinkedInJobs(
    page: Page,
    maxJobs: number,
    log: (msg: string, level?: 'info' | 'warn' | 'error') => void
  ): Promise<Array<{ title: string; company: string; location?: string; url?: string; cardIndex: number; isEasyApply: boolean }>> {
    type JobEntry = { title: string; company: string; location?: string; url?: string; cardIndex: number; isEasyApply: boolean };
    const jobs: JobEntry[] = [];

    log(`Page URL after navigation: ${page.url()}`);
    const pageTitle = await page.title().catch(() => '');
    log(`Page title: ${pageTitle}`);

    // ── Wait for page to settle and content to load ──
    // LinkedIn loads job results asynchronously; wait for network idle
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(3000);

    // ── Handle possible redirects (auth wall, country selector, etc.) ──
    const currentUrl = page.url();
    if (currentUrl.includes('/authwall') || currentUrl.includes('/login') || currentUrl.includes('/checkpoint')) {
      log('Page redirected to login/authwall — still not authenticated', 'warn');
      return jobs;
    }

    // ── Scroll to trigger lazy loading ──
    for (let scrollAttempt = 0; scrollAttempt < 3; scrollAttempt++) {
      await page.evaluate(() => {
        // Scroll the jobs list container or the window
        const listContainer = document.querySelector('.jobs-search-results-list, .scaffold-layout__list, [class*="jobs-search"]');
        if (listContainer) {
          listContainer.scrollTop += 500;
        } else {
          window.scrollBy(0, 400);
        }
      });
      await page.waitForTimeout(1500);
    }
    // Scroll back to top
    await page.evaluate(() => {
      const listContainer = document.querySelector('.jobs-search-results-list, .scaffold-layout__list, [class*="jobs-search"]');
      if (listContainer) listContainer.scrollTop = 0;
      else window.scrollTo(0, 0);
    });
    await page.waitForTimeout(1000);

    // ── Strategy 1: Use page.evaluate for robust extraction ──
    // This is the most resilient approach — find all links to /jobs/view/ and
    // traverse up to find the containing card element for context
    const extracted = await page.evaluate(() => {
      const results: Array<{
        title: string; company: string; location: string;
        url: string; isEasyApply: boolean;
      }> = [];
      const seen = new Set<string>();

      // Find all job links (links pointing to /jobs/view/ or /jobs/collections/)
      const jobLinks = document.querySelectorAll('a[href*="/jobs/view/"], a[href*="/jobs/collections/"]');

      for (const link of Array.from(jobLinks)) {
        const href = (link as HTMLAnchorElement).href || link.getAttribute('href') || '';
        // Extract the job ID to deduplicate
        const idMatch = href.match(/\/jobs\/view\/(\d+)/);
        const jobId = idMatch ? idMatch[1] : href;
        if (seen.has(jobId)) continue;
        seen.add(jobId);

        // Walk up to find the card container (usually an <li> or a <div> with data attributes)
        let card: HTMLElement | null = link as HTMLElement;
        for (let i = 0; i < 8; i++) {
          if (!card.parentElement) break;
          card = card.parentElement;
          // Stop when we hit something that looks like a card boundary
          const tag = card.tagName.toLowerCase();
          const cls = card.className || '';
          if (
            (tag === 'li' && (cls.includes('job') || cls.includes('ember') || cls.includes('scaffold') || cls.includes('occludable') || card.hasAttribute('data-occludable-job-id'))) ||
            (tag === 'div' && (cls.includes('job-card') || card.hasAttribute('data-job-id')))
          ) break;
        }

        // Extract title from the link text or nearby strong/span
        const titleEl = link.querySelector('strong, span[dir="ltr"], [class*="title"]') || link;
        const title = (titleEl.textContent || '').trim();

        // Extract company: look for subtitle/description elements within the card
        let company = '';
        const companySelectors = [
          '[class*="primary-description"]',
          '[class*="subtitle"]',
          '[class*="company"]',
          '.artdeco-entity-lockup__subtitle',
          'span[class*="job-card-container__primary-description"]',
        ];
        for (const sel of companySelectors) {
          const el = card.querySelector(sel);
          if (el && el.textContent) {
            company = el.textContent.trim();
            break;
          }
        }
        // Fallback: get the second line of text in the card
        if (!company && card !== link) {
          const spans = card.querySelectorAll('span, div');
          for (const s of Array.from(spans)) {
            const text = (s.textContent || '').trim();
            if (text && text !== title && !text.includes('Easy Apply') && text.length > 1 && text.length < 100) {
              company = text;
              break;
            }
          }
        }

        // Extract location
        let location = '';
        const locSelectors = [
          '[class*="metadata-item"]',
          '[class*="caption"]',
          '[class*="location"]',
          'li[class*="metadata"]',
        ];
        for (const sel of locSelectors) {
          const el = card.querySelector(sel);
          if (el && el.textContent) {
            location = el.textContent.trim();
            break;
          }
        }

        // Detect Easy Apply badge
        const cardText = card.textContent || '';
        const isEasyApply = cardText.includes('Easy Apply')
          || !!card.querySelector('[class*="easy-apply"], [class*="easyApply"]');

        if (title) {
          results.push({ title, company: company || 'Unknown', location, url: href, isEasyApply });
        }
      }

      return results;
    }).catch((err: Error) => {
      log(`JS extraction failed: ${err.message}`, 'warn');
      return [] as Array<{ title: string; company: string; location: string; url: string; isEasyApply: boolean }>;
    });

    if (extracted.length > 0) {
      log(`[Strategy 1: JS extraction] Found ${extracted.length} job listings`);
      for (let i = 0; i < Math.min(extracted.length, maxJobs + 2); i++) {
        const j = extracted[i];
        jobs.push({
          title: j.title,
          company: j.company,
          location: j.location || undefined,
          url: j.url.startsWith('http') ? j.url : `https://www.linkedin.com${j.url}`,
          cardIndex: i,
          isEasyApply: j.isEasyApply,
        });
      }
    }

    // ── Strategy 2: Fallback CSS selectors for older/different layouts ──
    if (jobs.length === 0) {
      log('[Strategy 2: CSS selectors] Trying fallback selectors...');
      const cardSelectors = [
        'li.ember-view.occludable-update',               // feed-style
        'li[data-occludable-job-id]',                     // data-attribute
        'div[data-job-id]',                               // job cards
        'li.scaffold-layout__list-item',                  // scaffold layout
        '.job-card-container--clickable',                  // clickable cards
        'ul[role="list"] > li',                           // generic list items in jobs
        '.jobs-search-results__list-item',                // search results
        'div.base-card',                                  // public/logged-out view
        'li.result-card',                                 // another logged-out variant
        'ul.jobs-search__results-list > li',              // public job search
      ];

      for (const sel of cardSelectors) {
        const candidate = page.locator(sel);
        const count = await candidate.count().catch(() => 0);
        if (count > 0) {
          log(`Found ${count} elements with selector: ${sel}`);
          for (let i = 0; i < Math.min(count, maxJobs + 2); i++) {
            try {
              const card = candidate.nth(i);
              await card.scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => {});

              const titleText = await card.locator('a[href*="/jobs/"] strong, a[href*="/jobs/"] span, [class*="title"], h3, h4').first()
                .textContent({ timeout: 1500 }).catch(() => '') || '';
              const companyText = await card.locator('[class*="company"], [class*="subtitle"], [class*="primary-description"]').first()
                .textContent({ timeout: 1000 }).catch(() => '') || '';
              const locText = await card.locator('[class*="location"], [class*="metadata"], [class*="caption"]').first()
                .textContent({ timeout: 1000 }).catch(() => '') || '';
              const href = await card.locator('a[href*="/jobs/"]').first()
                .getAttribute('href', { timeout: 1000 }).catch(() => '') || '';
              const easyText = await card.textContent({ timeout: 1000 }).catch(() => '') || '';

              if (titleText.trim()) {
                jobs.push({
                  title: titleText.trim(),
                  company: companyText.trim() || 'Unknown',
                  location: locText.trim() || undefined,
                  url: href ? (href.startsWith('http') ? href : `https://www.linkedin.com${href}`) : undefined,
                  cardIndex: i,
                  isEasyApply: easyText.includes('Easy Apply'),
                });
              }
            } catch {}
          }
          if (jobs.length > 0) break;
        }
      }
    }

    // ── Debug output when 0 jobs found ──
    if (jobs.length === 0) {
      log('DEBUG: 0 job cards found — dumping page diagnostics', 'warn');
      log(`DEBUG: Current URL: ${page.url()}`);
      log(`DEBUG: Page title: ${await page.title().catch(() => 'N/A')}`);

      // Count key elements on the page for diagnosis
      const diagnostics = await page.evaluate(() => {
        const counts: Record<string, number> = {};
        counts['a[href*="/jobs/"]'] = document.querySelectorAll('a[href*="/jobs/"]').length;
        counts['a[href*="/jobs/view/"]'] = document.querySelectorAll('a[href*="/jobs/view/"]').length;
        counts['li'] = document.querySelectorAll('li').length;
        counts['div[data-job-id]'] = document.querySelectorAll('div[data-job-id]').length;
        counts['[data-occludable-job-id]'] = document.querySelectorAll('[data-occludable-job-id]').length;
        counts['ul[role="list"]'] = document.querySelectorAll('ul[role="list"]').length;
        counts['.scaffold-layout'] = document.querySelectorAll('.scaffold-layout').length;
        // Get a sample of the body classes and structure
        const body = document.body;
        counts['body.children'] = body.children.length;

        return counts;
      }).catch(() => ({} as Record<string, number>));

      for (const [sel, count] of Object.entries(diagnostics)) {
        log(`DEBUG: ${sel} → ${count} elements`);
      }

      // Get first 800 chars of visible text to see what page we're on
      const visibleText = await page.evaluate(() => {
        return document.body.innerText.substring(0, 800);
      }).catch(() => 'Could not extract text');
      log(`DEBUG: Page text preview: ${visibleText.substring(0, 400).replace(/\n/g, ' | ')}`);
    }

    // Sort: Easy Apply jobs first
    jobs.sort((a, b) => (b.isEasyApply ? 1 : 0) - (a.isEasyApply ? 1 : 0));

    return jobs;
  }

  // ── LinkedIn: Process a single job ──
  private async processLinkedInJob(
    page: Page,
    job: { title: string; company: string; location?: string; url?: string; cardIndex: number; isEasyApply: boolean },
    index: number,
    runId: string,
    exploreMode: boolean,
    candidateProfile: CandidateProfile | undefined,
    log: (msg: string, level?: 'info' | 'warn' | 'error') => void,
  ): Promise<ApplicationResult> {
    const baseResult: ApplicationResult = {
      id: uuid(), runId, timestamp: now(), provider: 'linkedin',
      company: job.company, role: job.title, location: job.location || '',
      jobUrl: job.url || page.url(), status: 'OPENED',
      actionTaken: '', notes: '',
    };

    // ── Click on job card to open details ──
    try {
      // Prefer navigating directly to the job URL (most reliable)
      if (job.url) {
        log(`Navigating to job page: ${job.url}`);
        await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
      } else {
        // Fallback: try clicking a card element on the page
        const cardLinks = page.locator('a[href*="/jobs/view/"]');
        const count = await cardLinks.count().catch(() => 0);
        if (count > job.cardIndex) {
          await cardLinks.nth(job.cardIndex).click({ timeout: 3000 });
        } else {
          log(`No card link found at index ${job.cardIndex}`, 'warn');
          baseResult.status = 'FAILED';
          baseResult.actionTaken = 'Could not navigate to job listing';
          return baseResult;
        }
      }

      await page.waitForTimeout(2000);
      baseResult.jobUrl = page.url();
      log(`Opened job: ${job.title}`);
    } catch (err) {
      baseResult.status = 'FAILED';
      baseResult.actionTaken = 'Failed to open job listing';
      baseResult.notes = err instanceof Error ? err.message : 'click error';
      return baseResult;
    }

    // ── Detect apply button type ──
    const easyApplyBtn = page.locator([
      'button.jobs-apply-button:has-text("Easy Apply")',
      'button[aria-label*="Easy Apply"]',
      'button:has-text("Easy Apply")',
      '.jobs-apply-button--top-card button',
      '.jobs-s-apply button',
    ].join(', ')).first();

    const regularApplyBtn = page.locator([
      'button.jobs-apply-button:not(:has-text("Easy Apply"))',
      'a.jobs-apply-button',
      'a[href*="apply"]',
      'button:has-text("Apply")',
    ].join(', ')).first();

    const hasEasyApply = await easyApplyBtn.isVisible({ timeout: 3000 }).catch(() => false);
    const hasRegularApply = !hasEasyApply && await regularApplyBtn.isVisible({ timeout: 2000 }).catch(() => false);

    if (!hasEasyApply && !hasRegularApply) {
      // Check if it's an external apply or already applied
      const alreadyApplied = await page.locator(
        'span:has-text("Applied"), button:has-text("Applied"), .artdeco-inline-feedback:has-text("Applied")'
      ).first().isVisible({ timeout: 1000 }).catch(() => false);

      if (alreadyApplied) {
        baseResult.status = 'SKIPPED';
        baseResult.actionTaken = 'Already applied to this job';
        baseResult.notes = 'Previously applied';
        log(`Skipped: Already applied to ${job.title}`);
        return baseResult;
      }

      baseResult.status = 'SKIPPED';
      baseResult.actionTaken = 'No apply button found';
      baseResult.notes = 'Could not find Easy Apply or regular Apply button';
      log(`Skipped: No apply button for ${job.title}`, 'warn');
      return baseResult;
    }

    // ── Handle non-Easy-Apply (external redirect) ──
    if (!hasEasyApply && hasRegularApply) {
      baseResult.status = 'EXTERNAL_REDIRECT';
      baseResult.actionTaken = 'External apply — redirects to company ATS';
      baseResult.notes = 'Not Easy Apply; requires external application';
      log(`External redirect for: ${job.title}`);
      return baseResult;
    }

    // ── Click Easy Apply ──
    log(`Clicking Easy Apply for: ${job.title}`);
    try {
      await easyApplyBtn.click({ timeout: 5000 });
      baseResult.status = 'EASY_APPLY_CLICKED';
      baseResult.actionTaken = 'Clicked Easy Apply';
      await page.waitForTimeout(2000);
    } catch (err) {
      baseResult.status = 'FAILED';
      baseResult.actionTaken = 'Failed to click Easy Apply';
      baseResult.notes = err instanceof Error ? err.message : 'click error';
      return baseResult;
    }

    // ── Detect modal ──
    const modalSel = [
      '.jobs-easy-apply-modal',
      '.artdeco-modal[role="dialog"]',
      '[data-test-modal]',
      'div[role="dialog"]',
    ];

    const modalFound = await waitForAny(page, modalSel, 5000);
    if (!modalFound) {
      // Maybe it opened a new page or redirected
      if (page.url().includes('apply')) {
        baseResult.status = 'FORM_OPENED';
        baseResult.actionTaken = 'Apply form opened (non-modal)';
      } else {
        baseResult.status = 'FAILED';
        baseResult.actionTaken = 'Easy Apply modal did not open';
        baseResult.notes = 'Modal not detected after clicking Easy Apply';
      }
      return baseResult;
    }

    baseResult.status = 'FORM_OPENED';
    log(`Easy Apply modal opened for: ${job.title}`);

    // ── Explore mode: stop here ──
    if (exploreMode) {
      baseResult.status = 'FORM_OPENED';
      baseResult.actionTaken = 'Explore mode — opened apply form but did not fill or submit';
      baseResult.notes = 'Explore mode active';
      log(`[Explore] Modal opened — stopping (explore mode)`);
      await this.dismissLinkedInModal(page);
      return baseResult;
    }

    // ── Fill the form ──
    if (!candidateProfile) {
      baseResult.status = 'LIMITED_PROFILE';
      baseResult.actionTaken = 'No candidate profile — cannot fill form';
      baseResult.notes = 'Profile required for form filling';
      log(`No profile provided — skipping form fill`, 'warn');
      await this.dismissLinkedInModal(page);
      return baseResult;
    }

    // ── Multi-step form handling ──
    const applyResult = await this.handleLinkedInEasyApplyFlow(page, candidateProfile, log);
    baseResult.status = applyResult.status;
    baseResult.actionTaken = applyResult.actionTaken;
    baseResult.notes = applyResult.notes;

    return baseResult;
  }

  // ── LinkedIn: Handle multi-step Easy Apply flow ──
  private async handleLinkedInEasyApplyFlow(
    page: Page,
    profile: CandidateProfile,
    log: (msg: string, level?: 'info' | 'warn' | 'error') => void,
  ): Promise<{ status: ApplicationStatus; actionTaken: string; notes: string }> {
    const MAX_STEPS = 8;
    let totalFilled = 0;
    let totalSkipped: string[] = [];
    let currentStep = 0;

    for (let step = 0; step < MAX_STEPS; step++) {
      currentStep = step + 1;
      log(`Processing Easy Apply step ${currentStep}...`);

      // Fill current step's form fields
      try {
        const fillResult = await fillLinkedInEasyApplyStep(page, profile, (msg) => log(`  [Fill] ${msg}`));
        totalFilled += fillResult.totalFilled;
        totalSkipped.push(...fillResult.skippedFields);
        log(`Step ${currentStep}: filled ${fillResult.totalFilled}/${fillResult.totalInputs} fields`);
      } catch (err) {
        log(`Step ${currentStep} fill error: ${err instanceof Error ? err.message : 'unknown'}`, 'warn');
      }

      await page.waitForTimeout(1000);

      // ── Check for Submit button ──
      const submitBtn = page.locator([
        'button[aria-label="Submit application"]',
        'button:has-text("Submit application")',
        'button[aria-label="Submit"]',
        'footer button:has-text("Submit")',
      ].join(', ')).first();

      const hasSubmit = await submitBtn.isVisible({ timeout: 1500 }).catch(() => false);

      if (hasSubmit) {
        // ── Safety check before submit ──
        const safeToSubmit = await this.checkSafeToSubmit(page, totalSkipped, log);

        if (safeToSubmit) {
          log('Submitting application...');
          try {
            await submitBtn.click({ timeout: 3000 });
            await page.waitForTimeout(2000);

            // Check for success confirmation
            const success = await page.locator(
              '.artdeco-modal__header:has-text("Application sent"), ' +
              'h2:has-text("Application sent"), ' +
              'h2:has-text("submitted"), ' +
              '[data-test-modal-close-btn], ' +
              'button:has-text("Done")'
            ).first().isVisible({ timeout: 5000 }).catch(() => false);

            if (success) {
              // Dismiss success modal
              await safeClick(page, [
                'button[aria-label="Dismiss"]',
                'button:has-text("Done")',
                '[data-test-modal-close-btn]',
              ]);

              log('✓ Application submitted successfully!');
              return {
                status: 'SUBMITTED',
                actionTaken: `Submitted after ${currentStep} steps. Filled ${totalFilled} fields.`,
                notes: totalSkipped.length > 0 ? `Skipped fields: ${totalSkipped.join(', ')}` : 'All fields filled',
              };
            }

            // Submit was clicked but no clear success — still count it
            log('Submit clicked — no explicit confirmation detected');
            return {
              status: 'SUBMITTED',
              actionTaken: `Submit clicked after ${currentStep} steps (no explicit confirmation).`,
              notes: `Filled ${totalFilled} fields`,
            };
          } catch (err) {
            log(`Submit click failed: ${err instanceof Error ? err.message : 'error'}`, 'error');
            return {
              status: 'FORM_FILLED',
              actionTaken: 'Form filled but submit click failed',
              notes: err instanceof Error ? err.message : 'Submit error',
            };
          }
        } else {
          log('Submit available but safety check failed — not submitting', 'warn');
          await this.dismissLinkedInModal(page);
          return {
            status: 'FORM_PARTIALLY_FILLED',
            actionTaken: `Filled ${totalFilled} fields across ${currentStep} steps but did not submit (safety check)`,
            notes: `Unanswered/unsafe fields: ${totalSkipped.join(', ')}`,
          };
        }
      }

      // ── Check for Review button ──
      const reviewBtn = page.locator([
        'button[aria-label="Review your application"]',
        'button:has-text("Review")',
        'footer button:has-text("Review")',
      ].join(', ')).first();

      const hasReview = await reviewBtn.isVisible({ timeout: 1000 }).catch(() => false);
      if (hasReview) {
        log('Clicking Review...');
        await reviewBtn.click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(1500);
        continue; // Loop back to check for Submit
      }

      // ── Check for Next button ──
      const nextBtn = page.locator([
        'button[aria-label="Continue to next step"]',
        'button:has-text("Next")',
        'footer button:has-text("Next")',
      ].join(', ')).first();

      const hasNext = await nextBtn.isVisible({ timeout: 1500 }).catch(() => false);
      if (hasNext) {
        log(`Clicking Next (step ${currentStep})...`);
        await nextBtn.click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(2000);
        continue;
      }

      // No Next, Review, or Submit found — we're stuck
      log(`No navigation button found on step ${currentStep}`, 'warn');
      break;
    }

    // Fell through — filled but couldn't complete
    await this.dismissLinkedInModal(page);
    return {
      status: totalFilled > 0 ? 'FORM_PARTIALLY_FILLED' : 'FORM_OPENED',
      actionTaken: `Processed ${currentStep} steps, filled ${totalFilled} fields. Could not complete flow.`,
      notes: totalSkipped.length > 0 ? `Skipped: ${totalSkipped.join(', ')}` : 'Flow did not reach submit',
    };
  }

  // ── LinkedIn: Check if safe to submit ──
  private async checkSafeToSubmit(page: Page, skippedFields: string[], log: (msg: string, level?: 'info' | 'warn' | 'error') => void): Promise<boolean> {
    // Check for error indicators on the form
    const errors = page.locator(
      '.artdeco-inline-feedback--error, ' +
      '[data-test-form-element-error], ' +
      '.fb-dash-form-element__error-field, ' +
      '.jobs-easy-apply-form-element__error'
    );
    const errorCount = await errors.count().catch(() => 0);
    if (errorCount > 0) {
      log(`Found ${errorCount} form errors — unsafe to submit`, 'warn');
      return false;
    }

    // Check for required but empty fields
    const requiredEmpty = await page.evaluate(() => {
      const required = document.querySelectorAll('[required]:not([type="hidden"])');
      let empty = 0;
      required.forEach(el => {
        const val = (el as HTMLInputElement).value;
        if (!val || val.trim() === '') empty++;
      });
      return empty;
    }).catch(() => 0);

    if (requiredEmpty > 0) {
      log(`${requiredEmpty} required field(s) still empty — unsafe to submit`, 'warn');
      return false;
    }

    return true;
  }

  // ── LinkedIn: Dismiss/discard modal ──
  private async dismissLinkedInModal(page: Page): Promise<void> {
    // Try dismiss button first
    const dismissed = await safeClick(page, [
      'button[aria-label="Dismiss"]',
      'button[data-test-modal-close-btn]',
      '.artdeco-modal__dismiss',
    ]);

    if (dismissed) {
      await page.waitForTimeout(500);
      // Handle "Discard" confirmation
      await safeClick(page, [
        'button[data-test-dialog-primary-btn]',
        'button:has-text("Discard")',
        'button:has-text("Yes, discard")',
      ]);
      await page.waitForTimeout(500);
    }
  }

  // ═══════════════════════════════════════════════════
  // ██ INDEED PROVIDER
  // ═══════════════════════════════════════════════════
  private async executeIndeed(ctx: AgentContext): Promise<void> {
    const {
      runId, role, location, maxApplications, headless, flowMode,
      candidateProfile, onLog, onResult, onStep, onBrowserState,
      onJobProgress, isCancelled,
    } = ctx;
    const exploreMode = flowMode === 'explore';

    const log = (msg: string, level: 'info' | 'warn' | 'error' = 'info') =>
      onLog({ timestamp: now(), level, message: msg });

    let browser: Browser | null = null;
    let context: BrowserContext | null = null;

    try {
      // ── Step 1: Launch browser ──
      onStep('Launching Browser', 'active');
      onBrowserState('launching');
      browser = await chromium.launch({
        headless,
        args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
        slowMo: headless ? 0 : 80,
      });
      context = await browser.newContext({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        viewport: { width: 1366, height: 900 },
        locale: 'en-US',
      });
      const page = await context.newPage();
      onBrowserState('open');
      onStep('Launching Browser', 'completed');

      // ── Step 2: Navigate to Indeed search ──
      const searchUrl = buildSearchUrl('indeed', role, location);
      onStep('Searching Indeed Jobs', 'active', searchUrl);
      log(`Navigating to: ${searchUrl}`);
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(3000);
      log(`Landed on: ${page.url()}`);
      onStep('Searching Indeed Jobs', 'completed');

      // ── Step 3: Collect job listings ──
      onStep('Collecting Job Listings', 'active');

      // Scroll to trigger lazy loading
      for (let s = 0; s < 3; s++) {
        await page.evaluate(() => window.scrollBy(0, 400));
        await page.waitForTimeout(1200);
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(1000);

      // Strategy 1: page.evaluate for resilient extraction
      type IndeedJob = { title: string; company: string; location: string; url: string; jobKey: string };
      const extracted: IndeedJob[] = await page.evaluate(() => {
        const results: Array<{ title: string; company: string; location: string; url: string; jobKey: string }> = [];
        const seen = new Set<string>();

        // Find all job card anchors — Indeed uses data-jk attribute for job keys
        const jobAnchors = document.querySelectorAll('a[data-jk], a[id^="job_"], a[href*="/viewjob"], a[href*="&jk="], a.tapItem, a[class*="jcs-JobTitle"]');
        for (const anchor of Array.from(jobAnchors)) {
          const a = anchor as HTMLAnchorElement;
          const jk = a.getAttribute('data-jk') || a.id?.replace('job_', '') || '';
          const href = a.href || a.getAttribute('href') || '';
          // Deduplicate by job key or href
          const key = jk || href;
          if (seen.has(key) || !key) continue;
          seen.add(key);

          // Walk up to card container
          let card: HTMLElement = a;
          for (let i = 0; i < 6; i++) {
            if (!card.parentElement) break;
            card = card.parentElement;
            const tag = card.tagName.toLowerCase();
            const cls = card.className || '';
            if (
              (tag === 'li' && (cls.includes('job') || cls.includes('result') || cls.includes('tapItem'))) ||
              (tag === 'div' && (cls.includes('job_seen_beacon') || cls.includes('cardOutline') || cls.includes('result')))
            ) break;
          }

          // Extract title
          const titleEl = card.querySelector('h2, [class*="jobTitle"], [class*="JobTitle"], .title') || a;
          const title = (titleEl.textContent || '').trim();

          // Extract company
          let company = '';
          const compSelectors = ['[data-testid="company-name"]', '[class*="companyName"]', '[class*="company"]', '.companyInfo', 'span[class*="company"]'];
          for (const sel of compSelectors) {
            const el = card.querySelector(sel);
            if (el?.textContent) { company = el.textContent.trim(); break; }
          }

          // Extract location
          let loc = '';
          const locSelectors = ['[data-testid="text-location"]', '[class*="companyLocation"]', '[class*="location"]', '.companyLocation'];
          for (const sel of locSelectors) {
            const el = card.querySelector(sel);
            if (el?.textContent) { loc = el.textContent.trim(); break; }
          }

          if (title) {
            results.push({
              title,
              company: company || 'Unknown',
              location: loc,
              url: href.startsWith('http') ? href : (href ? `https://www.indeed.com${href}` : ''),
              jobKey: jk,
            });
          }
        }

        return results;
      }).catch((err: Error) => {
        log(`JS extraction failed: ${err.message}`, 'warn');
        return [] as IndeedJob[];
      });

      let jobs = extracted;

      // Strategy 2: CSS selector fallback
      if (jobs.length === 0) {
        log('[Fallback] Trying CSS selectors for Indeed cards...');
        const fallbackSelectors = [
          '.job_seen_beacon',
          '.jobsearch-ResultsList > li',
          '.tapItem',
          'a[data-jk]',
          'div[class*="cardOutline"]',
          'ul[id="mosaic-provider-jobcards"] > li',
          'td.resultContent',
        ];
        for (const sel of fallbackSelectors) {
          const candidates = page.locator(sel);
          const cnt = await candidates.count().catch(() => 0);
          if (cnt > 0) {
            log(`Found ${cnt} elements with: ${sel}`);
            for (let i = 0; i < Math.min(cnt, maxApplications + 2); i++) {
              try {
                const card = candidates.nth(i);
                const title = await card.locator('h2, [class*="jobTitle"], .title').first()
                  .textContent({ timeout: 1500 }).catch(() => '') || '';
                const comp = await card.locator('[data-testid="company-name"], [class*="companyName"], .company').first()
                  .textContent({ timeout: 1000 }).catch(() => '') || '';
                const href = await card.locator('a[href*="viewjob"], a[href*="jk="], a[data-jk], a[id^="job_"]').first()
                  .getAttribute('href', { timeout: 1000 }).catch(() => '') || '';
                if (title.trim()) {
                  jobs.push({
                    title: title.trim(), company: comp.trim() || 'Unknown',
                    location: '', url: href ? (href.startsWith('http') ? href : `https://www.indeed.com${href}`) : '',
                    jobKey: '',
                  });
                }
              } catch {}
            }
            if (jobs.length > 0) break;
          }
        }
      }

      // Debug output on 0 results
      if (jobs.length === 0) {
        log('DEBUG: 0 job cards found on Indeed — dumping diagnostics', 'warn');
        log(`DEBUG: URL: ${page.url()}`);
        log(`DEBUG: Title: ${await page.title().catch(() => 'N/A')}`);
        const diag = await page.evaluate(() => {
          const c: Record<string, number> = {};
          c['a[data-jk]'] = document.querySelectorAll('a[data-jk]').length;
          c['.tapItem'] = document.querySelectorAll('.tapItem').length;
          c['.job_seen_beacon'] = document.querySelectorAll('.job_seen_beacon').length;
          c['a[href*="viewjob"]'] = document.querySelectorAll('a[href*="viewjob"]').length;
          c['li'] = document.querySelectorAll('li').length;
          return c;
        }).catch(() => ({} as Record<string, number>));
        for (const [sel, cnt] of Object.entries(diag)) {
          log(`DEBUG: ${sel} → ${cnt} elements`);
        }
        const preview = await page.evaluate(() => document.body.innerText.substring(0, 400).replace(/\n/g, ' | '))
          .catch(() => 'N/A');
        log(`DEBUG: Text preview: ${preview}`);
      }

      log(`Found ${jobs.length} job listings on Indeed`);
      onStep('Collecting Job Listings', 'completed', `${jobs.length} jobs found`);

      if (jobs.length === 0) {
        onStep('No Jobs Found', 'failed', 'Could not find job listings on Indeed');
        return;
      }

      // ── Step 4: Process each job ──
      for (let i = 0; i < Math.min(jobs.length, maxApplications); i++) {
        const job = jobs[i];
        onJobProgress(i + 1, Math.min(jobs.length, maxApplications), job.title, job.company);
        const stepLabel = `Job ${i + 1}: ${job.title || 'Unknown'}`;
        onStep(stepLabel, 'active');
        log(`[${i + 1}/${Math.min(jobs.length, maxApplications)}] Processing: ${job.title} at ${job.company}`);

        try {
          // Navigate to the job (prefer direct URL)
          if (job.url) {
            await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 20000 });
            await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
          } else {
            // Click the card on the search page
            const cardLink = page.locator(`a[data-jk="${job.jobKey}"], a[id="job_${job.jobKey}"]`).first();
            if (await cardLink.isVisible({ timeout: 2000 }).catch(() => false)) {
              await cardLink.click({ timeout: 3000 });
            }
          }
          await page.waitForTimeout(2000);

          // Check for Apply button
          const applyBtn = page.locator([
            'button:has-text("Apply now")',
            'button:has-text("Apply on company site")',
            'a:has-text("Apply now")',
            '.ia-IndeedApplyButton',
            'button[id*="indeedApply"]',
            'button[class*="apply"]',
            'a[class*="apply"]',
            '#applyButtonLinkContainer a',
          ].join(', ')).first();

          const hasApply = await applyBtn.isVisible({ timeout: 3000 }).catch(() => false);

          if (hasApply) {
            if (exploreMode) {
              onResult({
                id: uuid(), runId, timestamp: now(), provider: 'indeed',
                company: job.company, role: job.title, location: job.location || location,
                jobUrl: page.url(), status: 'FORM_OPENED',
                actionTaken: 'Explore mode — found apply button', notes: 'Explore mode',
              });
              onStep(stepLabel, 'completed', 'Explore — apply button found');
            } else {
              await applyBtn.click({ timeout: 3000 }).catch(() => {});
              await page.waitForTimeout(2000);

              if (candidateProfile) {
                try {
                  const fillResult = await fillFormFields(page, candidateProfile, (msg) => log(`  [Fill] ${msg}`));
                  const status: ApplicationStatus = fillResult.totalFilled > 0 ? 'FORM_PARTIALLY_FILLED' : 'APPLY_CLICKED';
                  onResult({
                    id: uuid(), runId, timestamp: now(), provider: 'indeed',
                    company: job.company, role: job.title, location: job.location || location,
                    jobUrl: page.url(), status,
                    actionTaken: `Clicked apply, filled ${fillResult.totalFilled} fields`,
                    notes: fillResult.skippedFields.join(', '),
                  });
                  onStep(stepLabel, 'completed', `Filled ${fillResult.totalFilled} fields`);
                } catch {
                  onResult({
                    id: uuid(), runId, timestamp: now(), provider: 'indeed',
                    company: job.company, role: job.title, location: job.location || location,
                    jobUrl: page.url(), status: 'APPLY_CLICKED',
                    actionTaken: 'Clicked apply', notes: 'Could not fill form',
                  });
                  onStep(stepLabel, 'completed', 'Apply clicked');
                }
              } else {
                onResult({
                  id: uuid(), runId, timestamp: now(), provider: 'indeed',
                  company: job.company, role: job.title, location: job.location || location,
                  jobUrl: page.url(), status: 'LIMITED_PROFILE',
                  actionTaken: 'Apply clicked but no profile for filling',
                  notes: 'No candidate profile provided',
                });
                onStep(stepLabel, 'completed', 'No profile');
              }
            }
          } else {
            onResult({
              id: uuid(), runId, timestamp: now(), provider: 'indeed',
              company: job.company, role: job.title, location: job.location || location,
              jobUrl: page.url(), status: 'SKIPPED',
              actionTaken: 'No apply button found', notes: '',
            });
            onStep(stepLabel, 'skipped', 'No apply button');
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'error';
          onResult({
            id: uuid(), runId, timestamp: now(), provider: 'indeed',
            company: job.company, role: job.title, location: job.location || location,
            jobUrl: page.url(), status: 'FAILED',
            actionTaken: 'Error', notes: errMsg,
          });
          onStep(stepLabel, 'failed', errMsg);
        }

        // Navigate back to search results for next job (if we used direct nav)
        if (job.url) {
          await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
          await page.waitForTimeout(1500);
        } else {
          await page.waitForTimeout(1500);
        }
      }

      log('Indeed processing complete');
    } finally {
      if (!ctx.headless) {
        await new Promise(r => setTimeout(r, 3000));
      }
      if (context) await context.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
      onBrowserState('closed');
    }
  }

  // ═══════════════════════════════════════════════════
  // ██ GENERIC PROVIDER
  // ═══════════════════════════════════════════════════
  private async executeGeneric(ctx: AgentContext): Promise<void> {
    const {
      runId, role, location, maxApplications, headless, flowMode,
      onLog, onResult, onStep, onBrowserState, onJobProgress,
      candidateProfile, isCancelled,
    } = ctx;
    const exploreMode = flowMode === 'explore';

    const log = (msg: string, level: 'info' | 'warn' | 'error' = 'info') =>
      onLog({ timestamp: now(), level, message: msg });

    let browser: Browser | null = null;
    let context: BrowserContext | null = null;

    try {
      // ── Step 1: Launch browser ──
      onStep('Launching Browser', 'active');
      onBrowserState('launching');
      browser = await chromium.launch({
        headless,
        args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
      });
      context = await browser.newContext({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        viewport: { width: 1366, height: 900 },
        locale: 'en-US',
      });
      const page = await context.newPage();
      onBrowserState('open');
      onStep('Launching Browser', 'completed');

      // ── Step 2: Navigate to Google search ──
      const searchUrl = buildSearchUrl('generic', role, location);
      onStep('Google Jobs Search', 'active');
      log(`Navigating to: ${searchUrl}`);
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(3000);
      log(`Landed on: ${page.url()}`);
      onStep('Google Jobs Search', 'completed');

      // ── Step 3: Extract job-related links via page.evaluate ──
      onStep('Collecting Job Links', 'active');

      type GenericJob = { title: string; url: string; company: string; source: string };
      const extracted: GenericJob[] = await page.evaluate(() => {
        const results: Array<{ title: string; url: string; company: string; source: string }> = [];
        const seen = new Set<string>();

        // Google search result links (organic results)
        const allLinks = document.querySelectorAll('a[href]');
        for (const link of Array.from(allLinks)) {
          const a = link as HTMLAnchorElement;
          const href = a.href || '';
          const text = (a.textContent || '').trim();
          if (!text || text.length < 5 || text.length > 200) continue;

          const lText = text.toLowerCase();
          const lHref = href.toLowerCase();

          // Filter for job-related content
          const isJobRelated =
            lText.includes('job') || lText.includes('career') || lText.includes('hiring') ||
            lText.includes('apply') || lText.includes('position') || lText.includes('opening') ||
            lHref.includes('job') || lHref.includes('career') || lHref.includes('hiring') ||
            lHref.includes('apply') || lHref.includes('glassdoor') || lHref.includes('indeed') ||
            lHref.includes('linkedin.com/jobs') || lHref.includes('naukri') || lHref.includes('monster');

          if (!isJobRelated) continue;

          // Skip Google's own links, nav, footer
          if (lHref.includes('google.com/') && !lHref.includes('google.com/search')) continue;
          if (lHref.includes('youtube.com') || lHref.includes('accounts.google')) continue;
          if (lHref.startsWith('javascript:') || lHref.startsWith('#')) continue;

          if (seen.has(href)) continue;
          seen.add(href);

          // Try to determine source/company from the URL
          let source = 'web';
          try {
            const urlObj = new URL(href);
            source = urlObj.hostname.replace('www.', '');
          } catch {}

          results.push({
            title: text.substring(0, 120),
            url: href,
            company: source,
            source,
          });
        }

        return results;
      }).catch((err: Error) => {
        log(`JS extraction failed: ${err.message}`, 'warn');
        return [] as GenericJob[];
      });

      log(`Found ${extracted.length} job-related links`);

      // Debug on 0 results
      if (extracted.length === 0) {
        log('DEBUG: 0 job links found — dumping diagnostics', 'warn');
        log(`DEBUG: URL: ${page.url()}`);
        log(`DEBUG: Title: ${await page.title().catch(() => 'N/A')}`);
        const diag = await page.evaluate(() => {
          const c: Record<string, number> = {};
          c['a[href]'] = document.querySelectorAll('a[href]').length;
          c['h3'] = document.querySelectorAll('h3').length;
          c['div.g'] = document.querySelectorAll('div.g').length;
          return c;
        }).catch(() => ({} as Record<string, number>));
        for (const [sel, cnt] of Object.entries(diag)) {
          log(`DEBUG: ${sel} → ${cnt} elements`);
        }
        const preview = await page.evaluate(() => document.body.innerText.substring(0, 400).replace(/\n/g, ' | '))
          .catch(() => 'N/A');
        log(`DEBUG: Text preview: ${preview}`);
      }

      onStep('Collecting Job Links', 'completed', `${extracted.length} links found`);

      // ── Step 4: Process each link ──
      const toProcess = extracted.slice(0, maxApplications);
      for (let i = 0; i < toProcess.length; i++) {
        const job = toProcess[i];
        onJobProgress(i + 1, toProcess.length, job.title.substring(0, 60), job.source);
        const stepLabel = `Result ${i + 1}: ${job.title.substring(0, 40)}`;
        onStep(stepLabel, 'active');
        log(`[${i + 1}/${toProcess.length}] ${job.title} (${job.source})`);

        if (exploreMode) {
          // Explore mode: just record the finding
          onResult({
            id: uuid(), runId, timestamp: now(), provider: 'generic',
            company: job.source, role: job.title, location,
            jobUrl: job.url,
            status: 'SEARCHED',
            actionTaken: 'Explore mode — found job link', notes: `Source: ${job.source}`,
          });
          onStep(stepLabel, 'completed', 'Explore — recorded');
        } else {
          // Apply mode: visit the page and try to apply
          try {
            await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 20000 });
            await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
            await page.waitForTimeout(2000);

            // Look for apply buttons
            const applyBtn = page.locator([
              'a:has-text("Apply")', 'button:has-text("Apply")',
              'a:has-text("Apply Now")', 'button:has-text("Apply Now")',
              'a[href*="apply"]', 'input[value*="Apply"]',
            ].join(', ')).first();

            const hasApply = await applyBtn.isVisible({ timeout: 3000 }).catch(() => false);

            if (hasApply) {
              await applyBtn.click({ timeout: 3000 }).catch(() => {});
              await page.waitForTimeout(2000);

              let status: ApplicationStatus = 'APPLY_CLICKED';
              let actionTaken = 'Clicked apply button';
              let notes = '';

              if (candidateProfile) {
                try {
                  const fillResult = await fillFormFields(page, candidateProfile, (msg) => log(`  [Fill] ${msg}`));
                  status = fillResult.totalFilled > 0 ? 'FORM_PARTIALLY_FILLED' : 'APPLY_CLICKED';
                  actionTaken = `Clicked apply, filled ${fillResult.totalFilled} fields`;
                  notes = fillResult.skippedFields.join(', ');
                } catch {}
              }

              onResult({
                id: uuid(), runId, timestamp: now(), provider: 'generic',
                company: job.source, role: job.title, location,
                jobUrl: page.url(), status, actionTaken, notes,
              });
              onStep(stepLabel, 'completed', actionTaken);
            } else {
              onResult({
                id: uuid(), runId, timestamp: now(), provider: 'generic',
                company: job.source, role: job.title, location,
                jobUrl: page.url(), status: 'SEARCHED',
                actionTaken: 'Visited page, no apply button found', notes: '',
              });
              onStep(stepLabel, 'completed', 'No apply button');
            }
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : 'error';
            onResult({
              id: uuid(), runId, timestamp: now(), provider: 'generic',
              company: job.source, role: job.title, location,
              jobUrl: job.url, status: 'FAILED',
              actionTaken: 'Error visiting page', notes: errMsg,
            });
            onStep(stepLabel, 'failed', errMsg);
          }
        }

        await page.waitForTimeout(1000 + Math.random() * 1000);
      }

      log('Generic search complete');
    } finally {
      if (!ctx.headless) {
        await new Promise(r => setTimeout(r, 3000));
      }
      if (context) await context.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
      onBrowserState('closed');
    }
  }

  // ═══════════════════════════════════════════════════
  // ██ GREENHOUSE PROVIDER
  // ═══════════════════════════════════════════════════
  private async executeGreenhouse(ctx: AgentContext): Promise<void> {
    const {
      runId, role, location, maxApplications, headless, flowMode,
      candidateProfile, onLog, onResult, onStep, onBrowserState,
      onJobProgress, isCancelled,
    } = ctx;
    const exploreMode = flowMode === 'explore';

    const log = (msg: string, level: 'info' | 'warn' | 'error' = 'info') =>
      onLog({ timestamp: now(), level, message: msg });

    let browser: Browser | null = null;
    let context: BrowserContext | null = null;

    try {
      onStep('Launching Browser', 'active');
      onBrowserState('launching');
      browser = await chromium.launch({
        headless,
        args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
        slowMo: headless ? 0 : 80,
      });
      context = await browser.newContext({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        viewport: { width: 1366, height: 900 },
        locale: 'en-US',
      });
      const page = await context.newPage();
      onBrowserState('open');
      onStep('Launching Browser', 'completed');

      // Search Greenhouse boards via Google (Greenhouse doesn't have a unified search)
      const searchUrl = `https://www.google.com/search?q=site:boards.greenhouse.io+${encodeURIComponent(role)}+${encodeURIComponent(location)}`;
      onStep('Searching Greenhouse Jobs', 'active', searchUrl);
      log(`Searching for Greenhouse jobs: ${searchUrl}`);
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(3000);
      onStep('Searching Greenhouse Jobs', 'completed');

      // Extract Greenhouse job links from Google results
      onStep('Collecting Job Listings', 'active');
      const ghLinks = await page.evaluate(() => {
        const results: Array<{ title: string; url: string; company: string }> = [];
        const seen = new Set<string>();
        const links = document.querySelectorAll('a[href*="boards.greenhouse.io"], a[href*="grnh.se"]');
        for (const a of Array.from(links)) {
          const href = (a as HTMLAnchorElement).href || '';
          if (seen.has(href) || !href.includes('greenhouse')) continue;
          seen.add(href);
          const text = (a.textContent || '').trim();
          // Try to extract company from URL: boards.greenhouse.io/companyname/jobs/id
          let company = 'Unknown';
          const match = href.match(/boards\.greenhouse\.io\/([^\/]+)/);
          if (match) company = match[1].replace(/[-_]/g, ' ');
          if (text && text.length > 3) {
            results.push({ title: text.substring(0, 120), url: href, company });
          }
        }
        return results;
      }).catch(() => [] as Array<{ title: string; url: string; company: string }>);

      log(`Found ${ghLinks.length} Greenhouse job links`);
      onStep('Collecting Job Listings', 'completed', `${ghLinks.length} jobs found`);

      if (ghLinks.length === 0) {
        onStep('No Jobs Found', 'failed', 'No Greenhouse job listings found');
        return;
      }

      // Process each Greenhouse job
      const toProcess = ghLinks.slice(0, maxApplications);
      for (let i = 0; i < toProcess.length; i++) {
        if (isCancelled()) {
          log('Run cancelled by user');
          break;
        }

        const job = toProcess[i];
        onJobProgress(i + 1, toProcess.length, job.title, job.company);
        const stepLabel = `Job ${i + 1}: ${job.title}`;
        onStep(stepLabel, 'active');
        log(`[${i + 1}/${toProcess.length}] Processing: ${job.title} (${job.company})`);

        try {
          await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 20000 });
          await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
          await page.waitForTimeout(2000);

          // Look for Greenhouse apply button
          const applyBtn = page.locator([
            'a:has-text("Apply for this job")',
            'a:has-text("Apply Now")',
            'a[href*="#app"]',
            'button:has-text("Apply")',
            'input[value*="Apply"]',
          ].join(', ')).first();

          const hasApply = await applyBtn.isVisible({ timeout: 3000 }).catch(() => false);

          if (hasApply) {
            if (exploreMode) {
              onResult({
                id: uuid(), runId, timestamp: now(), provider: 'greenhouse',
                company: job.company, role: job.title, location,
                jobUrl: page.url(), status: 'FORM_OPENED',
                actionTaken: 'Explore mode — found apply button', notes: 'Greenhouse job board',
              });
              onStep(stepLabel, 'completed', 'Explore — apply available');
            } else {
              await applyBtn.click({ timeout: 3000 }).catch(() => {});
              await page.waitForTimeout(2000);

              let status: ApplicationStatus = 'APPLY_CLICKED';
              let actionTaken = 'Clicked apply on Greenhouse';
              let notes = '';

              if (candidateProfile) {
                try {
                  const fillResult = await fillFormFields(page, candidateProfile, (msg) => log(`  [Fill] ${msg}`));
                  status = fillResult.totalFilled > 0 ? 'FORM_PARTIALLY_FILLED' : 'APPLY_CLICKED';
                  actionTaken = `Clicked apply, filled ${fillResult.totalFilled} fields`;
                  notes = fillResult.skippedFields.length > 0 ? `Skipped: ${fillResult.skippedFields.join(', ')}` : '';
                } catch {}
              }

              onResult({
                id: uuid(), runId, timestamp: now(), provider: 'greenhouse',
                company: job.company, role: job.title, location,
                jobUrl: page.url(), status, actionTaken, notes,
              });
              onStep(stepLabel, 'completed', actionTaken);
            }
          } else {
            onResult({
              id: uuid(), runId, timestamp: now(), provider: 'greenhouse',
              company: job.company, role: job.title, location,
              jobUrl: page.url(), status: 'SEARCHED',
              actionTaken: 'Visited page, no apply button found', notes: 'Greenhouse board',
            });
            onStep(stepLabel, 'completed', 'No apply button');
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'error';
          onResult({
            id: uuid(), runId, timestamp: now(), provider: 'greenhouse',
            company: job.company, role: job.title, location,
            jobUrl: job.url, status: 'FAILED',
            actionTaken: 'Error', notes: errMsg,
          });
          onStep(stepLabel, 'failed', errMsg);
        }

        await page.waitForTimeout(1500 + Math.random() * 1500);
      }

      log('Greenhouse processing complete');
    } finally {
      if (!ctx.headless) {
        await new Promise(r => setTimeout(r, 3000));
      }
      if (context) await context.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
      onBrowserState('closed');
    }
  }
}
