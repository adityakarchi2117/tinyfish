import { v4 as uuid } from 'uuid';
import { AgentAdapter, AgentContext } from './adapter';
import { ApplicationResult } from '../types';
import { config } from '../config';

type ProviderKey = 'linkedin' | 'indeed' | 'greenhouse' | 'lever' | 'generic';

function now() {
  return new Date().toISOString();
}

/**
 * TinyFish Web Agent Adapter
 *
 * Uses the TinyFish SSE endpoint to run browser automation tasks.
 * API: POST {baseUrl}/automation/run-sse
 * Auth: X-API-Key header
 * Response: Server-Sent Events stream with live updates and a STREAMING_URL
 *
 * Fallback: async endpoint POST {baseUrl}/automation/run-async
 * with polling via GET {baseUrl}/automation/run/{runId}/status
 */
export class TinyFishAgentAdapter implements AgentAdapter {
  name = 'tinyfish';

  isAvailable(): boolean {
    return !!config.tinyfish.apiKey && config.tinyfish.apiKey !== 'your_tinyfish_api_key_here';
  }

  async execute(ctx: AgentContext): Promise<void> {
    const { runId, role, location, maxApplications, provider, candidateProfile, flowMode, onLog, onResult, onStep, onBrowserState, onStatusChange } = ctx;
    const exploreMode = flowMode === 'explore';

    onStep('TinyFish Agent Starting', 'active', `Connecting to TinyFish cloud agent (${exploreMode ? 'Explore' : 'Apply'} mode)`);
    onBrowserState('tinyfish_connecting');

    const goal = this.buildTask(role, location, maxApplications, candidateProfile, provider, exploreMode);

    onLog({ timestamp: now(), level: 'info', message: `Connecting to TinyFish Web Agent (${exploreMode ? 'Explore' : 'Apply'} mode)...` });
    if (onStatusChange) onStatusChange('RUNNING');

    try {
      await this.executeSSE(ctx, goal);
    } catch (sseErr) {
      onLog({
        timestamp: now(),
        level: 'warn',
        message: `SSE failed (${sseErr instanceof Error ? sseErr.message : 'unknown'}), trying async...`,
      });
      await this.executeAsync(ctx, goal);
    }
  }

  // ── SSE Execution ──
  private async executeSSE(ctx: AgentContext, goal: string): Promise<void> {
    const { onLog, onResult, runId, role, location, provider, onStep, onBrowserState } = ctx;
    const siteUrl = provider === 'linkedin' ? 'https://www.linkedin.com/jobs'
      : provider === 'greenhouse' ? 'https://boards.greenhouse.io'
      : provider === 'lever' ? 'https://jobs.lever.co'
      : provider === 'generic' ? 'https://www.google.com'
      : 'https://in.indeed.com';

    const url = `${config.tinyfish.baseUrl}/automation/run-sse`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4 * 60 * 1000); // 4 min

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': config.tinyfish.apiKey,
        },
        body: JSON.stringify({
          url: siteUrl,
          goal,
        }),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timeout);
      throw err;
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`TinyFish SSE error ${response.status}: ${errText}`);
    }

    onLog({ timestamp: now(), level: 'info', message: `TinyFish agent started on ${provider || 'indeed'}, receiving events...` });
    onStep('TinyFish Agent Running', 'active', 'Receiving live events');
    onBrowserState('tinyfish_running');

    // Read SSE stream
    const reader = response.body?.getReader();
    if (!reader) {
      clearTimeout(timeout);
      throw new Error('No response stream available');
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let agentOutput = '';
    let lastStreamUrl = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        // Split on double newline (SSE event boundary)
        const parts = buffer.split('\n\n');
        buffer = parts.pop() || '';

        for (const part of parts) {
          const lines = part.split('\n');
          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            const data = line.slice(6).trim();
            if (!data) continue;

            try {
              const parsed = JSON.parse(data);

              // Capture streaming URL for live browser view (deduplicate)
              if (parsed.streaming_url || parsed.streamingUrl) {
                const streamUrl = parsed.streaming_url || parsed.streamingUrl;
                if (streamUrl !== lastStreamUrl) {
                  lastStreamUrl = streamUrl;
                  onLog({ timestamp: now(), level: 'info', message: `Live browser view: ${streamUrl}` });
                }
              }

              // Log status updates
              if (parsed.status) {
                onLog({ timestamp: now(), level: 'info', message: `Agent: ${parsed.status}` });
              }
              if (parsed.message) {
                onLog({ timestamp: now(), level: 'info', message: `Agent: ${parsed.message}` });
              }

              // Collect output/result
              if (parsed.output) agentOutput = parsed.output;
              if (parsed.result) agentOutput = typeof parsed.result === 'string' ? parsed.result : JSON.stringify(parsed.result);
            } catch {
              // Not JSON, treat as plain text log
              if (data !== '[DONE]') {
                onLog({ timestamp: now(), level: 'info', message: `Agent: ${data}` });
                agentOutput += data + '\n';
              }
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
      clearTimeout(timeout);
    }

    // Parse final results from agent output
    const results = this.parseResults(agentOutput, runId, role, location, provider);
    for (const r of results) {
      onResult(r);
    }

    onStep('TinyFish Agent Completed', 'completed', `${results.length} job(s) processed`);
    onBrowserState('closed');
    onLog({
      timestamp: now(),
      level: 'info',
      message: `TinyFish agent completed. ${results.length} job(s) processed.`,
    });
  }

  // ── Async Execution (fallback) ──
  private async executeAsync(ctx: AgentContext, goal: string): Promise<void> {
    const { onLog, onResult, runId, role, location, provider } = ctx;
    const siteUrl = provider === 'linkedin' ? 'https://www.linkedin.com/jobs'
      : provider === 'greenhouse' ? 'https://boards.greenhouse.io'
      : provider === 'lever' ? 'https://jobs.lever.co'
      : provider === 'generic' ? 'https://www.google.com'
      : 'https://in.indeed.com';

    const url = `${config.tinyfish.baseUrl}/automation/run-async`;

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30000); // 30s for initial request

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': config.tinyfish.apiKey,
      },
      signal: controller.signal,
      body: JSON.stringify({
        url: siteUrl,
        goal,
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`TinyFish async error ${response.status}: ${errText}`);
    }

    const data = await response.json();
    const taskRunId = data.runId || data.run_id || data.id;

    if (!taskRunId) throw new Error('No run ID returned from TinyFish');

    onLog({ timestamp: now(), level: 'info', message: `TinyFish task started: ${taskRunId}` });

    // Poll for completion
    const maxPolls = 60;
    for (let i = 0; i < maxPolls; i++) {
      await new Promise(r => setTimeout(r, 5000));

      try {
        const statusUrl = `${config.tinyfish.baseUrl}/automation/run/${encodeURIComponent(taskRunId)}/status`;
        const statusRes = await fetch(statusUrl, {
          headers: { 'X-API-Key': config.tinyfish.apiKey },
        });

        if (!statusRes.ok) continue;

        const statusData = await statusRes.json();
        onLog({ timestamp: now(), level: 'info', message: `Poll #${i + 1}: ${statusData.status || 'running'}` });

        if (statusData.status === 'completed' || statusData.status === 'done') {
          const output = statusData.output || statusData.result || '';
          const results = this.parseResults(
            typeof output === 'string' ? output : JSON.stringify(output),
            runId,
            role,
            location,
            provider,
          );
          for (const r of results) onResult(r);

          onLog({ timestamp: now(), level: 'info', message: `TinyFish completed. ${results.length} job(s).` });
          return;
        }

        if (statusData.status === 'failed' || statusData.status === 'error') {
          throw new Error(statusData.error || 'TinyFish task failed');
        }
      } catch (pollErr) {
        if (pollErr instanceof Error && pollErr.message.includes('TinyFish task failed')) throw pollErr;
        // Transient error, keep polling
      }
    }

    throw new Error('TinyFish task timed out after 5 minutes');
  }

  // ── Build Task Instruction ──
  private buildTask(role: string, location: string, maxApps: number, profile: any, provider?: string, exploreMode?: boolean): string {
    const siteName = provider === 'linkedin' ? 'LinkedIn' : provider === 'greenhouse' ? 'Greenhouse' : provider === 'lever' ? 'Lever' : provider === 'generic' ? 'Google Jobs' : 'Indeed';

    const profileSection = profile
      ? `If an application form appears, fill in:
  - Full Name: ${profile.fullName || 'N/A'}
  - Email: ${profile.email || 'N/A'}
  - Phone: ${profile.phone || 'N/A'}
  - Location: ${profile.location || 'N/A'}
  ${profile.linkedinUrl ? `- LinkedIn URL: ${profile.linkedinUrl}` : ''}
  ${profile.portfolioUrl ? `- Portfolio URL: ${profile.portfolioUrl}` : ''}`
      : 'If an application form appears, note it but do not fill any fields.';

    const modeInstructions = exploreMode
      ? `MODE: EXPLORE ONLY
- Do NOT click Apply or submit any applications.
- Only browse, view job details, and collect information.
- Note whether each job has an "Apply" or "Easy Apply" button.`
      : `MODE: APPLY
- Click "Apply", "Easy Apply", or "Apply Now" buttons when found.
- ${profileSection}
- If the form has a Submit button and all required fields are filled, submit the application.
- If redirected to an external site, note it as "External Redirect".`;

    const loginHandling = provider === 'linkedin'
      ? `\nLogin Handling:
- If you see a login page or auth wall, wait — the user will log in manually.
- After login is detected, resume the job search.
- LinkedIn Easy Apply modals may have multiple steps (Next → Next → Review → Submit).`
      : '';

    return `
Search for "${role}" jobs in "${location}" on ${siteName}.

${modeInstructions}
${loginHandling}

Steps:
1. Navigate to ${siteName} and use the search fields to search for "${role}" in "${location}"
2. Wait for results to fully load (scroll down to trigger lazy loading if needed)
3. For each of the first ${maxApps} job listings:
   a. Click on the listing to view details
   b. Note the company name, job title, location, and URL
   c. ${exploreMode ? 'Note if an Apply button exists but do NOT click it' : 'Try to click any "Apply", "Easy Apply", or "Apply now" button'}
   d. Go back to search results
4. After processing ${maxApps} jobs, provide a summary as a JSON array:

[{"company":"Company Name","title":"Job Title","url":"job url","location":"City, State","status":"Applied|Clicked|Explored|Skipped|External|Failed","notes":"brief reason"}]

IMPORTANT:
- Always return the JSON summary at the end.
- If a page takes too long, skip it and move on.
- Move quickly but wait for pages to load before interacting.
    `.trim();
  }

  // ── Parse Results from Agent Output ──
  private parseResults(output: string, runId: string, role: string, location: string, provider?: string): ApplicationResult[] {
    const siteLabel = provider === 'linkedin' ? 'LinkedIn' : provider === 'greenhouse' ? 'Greenhouse' : provider === 'lever' ? 'Lever' : provider === 'generic' ? 'Google Jobs' : 'Indeed';
    // Try to find JSON array in output
    try {
      const jsonMatch = output.match(/\[[\s\S]*?\]/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (Array.isArray(parsed)) {
          return parsed.map((item: any) => ({
            id: uuid(),
            runId,
            timestamp: now(),
            provider: siteLabel,
            company: item.company || 'Unknown',
            role: item.title || item.role || role,
            location,
            jobUrl: item.url || '',
            status: this.mapStatus(item.status),
            actionTaken: item.status || 'Processed',
            notes: item.notes || item.reason || '',
          }));
        }
      }
    } catch {}

    // If no JSON found, return a single summary result
    return [
      {
        id: uuid(),
        runId,
        timestamp: now(),
        provider: siteLabel,
        company: 'Various',
        role,
        location,
        jobUrl: '',
        status: output ? 'SEARCHED' : 'FAILED',
        actionTaken: 'Agent completed',
        notes: output ? 'Results processed by TinyFish agent' : 'No output from agent',
      },
    ];
  }

  private mapStatus(status: string | undefined): ApplicationResult['status'] {
    if (!status) return 'SEARCHED';
    const s = status.toLowerCase();
    if (s.includes('submitted') || s.includes('applied')) return 'SUBMITTED';
    if (s.includes('easy apply') || s.includes('easy_apply')) return 'EASY_APPLY_CLICKED';
    if (s.includes('click') || s.includes('apply')) return 'APPLY_CLICKED';
    if (s.includes('external') || s.includes('redirect')) return 'EXTERNAL_REDIRECT';
    if (s.includes('fill') || s.includes('partial')) return 'FORM_PARTIALLY_FILLED';
    if (s.includes('form') || s.includes('opened')) return 'FORM_OPENED';
    if (s.includes('explore') || s.includes('browse')) return 'SEARCHED';
    if (s.includes('skip')) return 'SKIPPED';
    if (s.includes('fail') || s.includes('error')) return 'FAILED';
    if (s.includes('search')) return 'SEARCHED';
    return 'OPENED';
  }
}
