import { Page, Locator } from 'playwright';
import * as fs from 'fs';
import { CandidateProfile } from '../types';

function now() { return new Date().toISOString(); }

// ── Label-based field matching keywords ──
const FIELD_PATTERNS: Record<string, { keywords: string[]; type: 'text' | 'email' | 'tel' | 'textarea' | 'select' | 'number' }> = {
  fullName:    { keywords: ['full name', 'your name', 'first name', 'name', 'applicant name'], type: 'text' },
  firstName:   { keywords: ['first name', 'given name'], type: 'text' },
  lastName:    { keywords: ['last name', 'family name', 'surname'], type: 'text' },
  email:       { keywords: ['email', 'e-mail', 'email address'], type: 'email' },
  phone:       { keywords: ['phone', 'mobile', 'telephone', 'contact number', 'phone number', 'mobile number'], type: 'tel' },
  location:    { keywords: ['city', 'location', 'current city', 'current location', 'address'], type: 'text' },
  linkedin:    { keywords: ['linkedin', 'linkedin url', 'linkedin profile'], type: 'text' },
  portfolio:   { keywords: ['portfolio', 'website', 'personal website', 'personal url', 'github', 'url'], type: 'text' },
  summary:     { keywords: ['summary', 'cover letter', 'about you', 'about yourself', 'additional information', 'cover'], type: 'textarea' },
  experience:  { keywords: ['years of experience', 'years experience', 'experience', 'total experience', 'how many years'], type: 'number' },
  notice:      { keywords: ['notice period', 'notice', 'availability', 'start date', 'when can you start', 'earliest start'], type: 'text' },
};

// Keywords for screening questions that can be answered from profile
const SCREENING_YES_NO: Record<string, { keywords: string[]; answer: (profile: CandidateProfile) => 'yes' | 'no' | null }> = {
  workAuth: {
    keywords: ['authorized to work', 'legally authorized', 'work authorization', 'right to work', 'eligible to work', 'legally eligible', 'do you have the right'],
    answer: (p) => p.workAuthorization ? 'yes' : null,
  },
  sponsorship: {
    keywords: ['require sponsorship', 'visa sponsorship', 'need sponsorship', 'immigration sponsorship', 'require visa', 'need visa'],
    answer: () => 'no', // Safe default: say no for sponsorship requirement
  },
  relocate: {
    keywords: ['willing to relocate', 'open to relocation', 'relocate'],
    answer: () => null, // Don't answer relocation questions automatically
  },
};

export interface FillResult {
  filledFields: string[];
  skippedFields: string[];
  totalInputs: number;
  totalFilled: number;
}

/**
 * Smart autofill engine that identifies form fields by:
 * 1. Associated label text
 * 2. Placeholder text
 * 3. aria-label attribute
 * 4. Nearby text content
 * 5. Input name/id patterns
 */
export async function fillFormFields(
  page: Page,
  profile: CandidateProfile,
  onLog?: (msg: string) => void
): Promise<FillResult> {
  const filled: string[] = [];
  const skipped: string[] = [];
  let totalInputs = 0;

  const log = (msg: string) => { if (onLog) onLog(msg); };

  // Build value map from profile
  const profileValues: Record<string, string> = {};
  if (profile.fullName) {
    profileValues['fullName'] = profile.fullName;
    const parts = profile.fullName.split(' ');
    if (parts.length >= 2) {
      profileValues['firstName'] = parts[0];
      profileValues['lastName'] = parts.slice(1).join(' ');
    }
  }
  if (profile.email) profileValues['email'] = profile.email;
  if (profile.phone) profileValues['phone'] = profile.phone;
  if (profile.location) profileValues['location'] = profile.location;
  if (profile.linkedinUrl) profileValues['linkedin'] = profile.linkedinUrl;
  if (profile.portfolioUrl) profileValues['portfolio'] = profile.portfolioUrl;
  if (profile.summary) profileValues['summary'] = profile.summary;
  if (profile.yearsExperience !== undefined) profileValues['experience'] = profile.yearsExperience.toString();
  if (profile.noticePeriod) profileValues['notice'] = profile.noticePeriod;
  if (profile.coverLetterText) profileValues['summary'] = profile.coverLetterText; // coverLetter overrides summary

  // ── Upload resume if available ──
  if (profile.resumePath && fs.existsSync(profile.resumePath)) {
    await uploadResumeFile(page, profile.resumePath, log);
  }

  // ── Fill text inputs & textareas ──
  const inputs = page.locator('input:visible, textarea:visible').filter({
    has: page.locator(':scope'), // only visible
  });

  const inputCount = await inputs.count().catch(() => 0);
  totalInputs = inputCount;

  for (let i = 0; i < inputCount; i++) {
    try {
      const input = inputs.nth(i);
      const isVisible = await input.isVisible({ timeout: 300 }).catch(() => false);
      if (!isVisible) continue;

      const inputType = await input.getAttribute('type').catch(() => '') || '';
      // Skip non-text inputs
      if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image'].includes(inputType)) continue;

      // Skip already-filled inputs
      const currentValue = await input.inputValue().catch(() => '');
      if (currentValue && currentValue.trim().length > 0) continue;

      // Gather identifiers
      const identifiers = await getFieldIdentifiers(page, input);
      const identifierText = identifiers.join(' ').toLowerCase();

      // Match against profile fields
      let matched = false;
      for (const [fieldKey, patterns] of Object.entries(FIELD_PATTERNS)) {
        const value = profileValues[fieldKey];
        if (!value) continue;

        for (const keyword of patterns.keywords) {
          if (identifierText.includes(keyword)) {
            try {
              await input.click({ timeout: 1000 });
              await input.fill(value);
              filled.push(fieldKey);
              log(`Filled "${fieldKey}" with "${value.substring(0, 30)}..."`);
              matched = true;
            } catch (e) {
              log(`Failed to fill "${fieldKey}": ${e instanceof Error ? e.message : 'error'}`);
            }
            break;
          }
        }
        if (matched) break;
      }

      if (!matched) {
        // Try attribute-only matching as fallback
        const attrMatched = await tryAttributeMatch(input, profileValues);
        if (attrMatched) {
          filled.push(attrMatched.field);
          log(`Filled "${attrMatched.field}" via attribute match`);
        } else {
          const label = identifiers[0] || 'unknown';
          if (label !== 'unknown' && label.trim().length > 2) {
            skipped.push(label.substring(0, 50));
          }
        }
      }
    } catch {}
  }

  // ── Handle select dropdowns ──
  await fillSelectDropdowns(page, profile, filled, skipped, log);

  // ── Handle radio buttons / yes-no screening questions ──
  await fillRadioButtons(page, profile, filled, skipped, log);

  return { filledFields: filled, skippedFields: skipped, totalInputs, totalFilled: filled.length };
}

/**
 * LinkedIn Easy Apply specific form filler.
 * LinkedIn uses specific component IDs and structures.
 */
export async function fillLinkedInEasyApplyStep(
  page: Page,
  profile: CandidateProfile,
  onLog?: (msg: string) => void
): Promise<FillResult> {
  const filled: string[] = [];
  const skipped: string[] = [];
  let totalInputs = 0;
  const log = (msg: string) => { if (onLog) onLog(msg); };

  const profileValues: Record<string, string> = {};
  if (profile.fullName) {
    profileValues['fullName'] = profile.fullName;
    const parts = profile.fullName.split(' ');
    if (parts.length >= 2) {
      profileValues['firstName'] = parts[0];
      profileValues['lastName'] = parts.slice(1).join(' ');
    }
  }
  if (profile.email) profileValues['email'] = profile.email;
  if (profile.phone) profileValues['phone'] = profile.phone;
  if (profile.location) profileValues['location'] = profile.location;
  if (profile.linkedinUrl) profileValues['linkedin'] = profile.linkedinUrl;
  if (profile.portfolioUrl) profileValues['portfolio'] = profile.portfolioUrl;
  if (profile.summary) profileValues['summary'] = profile.summary;
  if (profile.yearsExperience !== undefined) profileValues['experience'] = profile.yearsExperience.toString();
  if (profile.noticePeriod) profileValues['notice'] = profile.noticePeriod;
  if (profile.workAuthorization) profileValues['authorization'] = profile.workAuthorization;
  if (profile.coverLetterText) profileValues['summary'] = profile.coverLetterText;

  // ── Upload resume into modal if available ──
  if (profile.resumePath && fs.existsSync(profile.resumePath)) {
    await uploadResumeInModal(page, profile.resumePath, log);
  }

  // ── LinkedIn modal-specific selectors ──
  const modal = page.locator('.jobs-easy-apply-modal, .artdeco-modal, [data-test-modal]').first();
  const modalVisible = await modal.isVisible({ timeout: 2000 }).catch(() => false);
  if (!modalVisible) {
    log('No Easy Apply modal found');
    return { filledFields: filled, skippedFields: skipped, totalInputs: 0, totalFilled: 0 };
  }

  // Find all form groups within the modal
  const formGroups = modal.locator('.fb-dash-form-element, .jobs-easy-apply-form-section__grouping, div[data-test-form-element], .artdeco-text-input');

  const groupCount = await formGroups.count().catch(() => 0);
  log(`Found ${groupCount} form groups in Easy Apply modal`);

  // Also try direct input finding within modal
  const allInputs = modal.locator('input:visible, textarea:visible, select:visible');
  totalInputs = await allInputs.count().catch(() => 0);

  // Fill each input in modal
  for (let i = 0; i < totalInputs; i++) {
    try {
      const input = allInputs.nth(i);
      if (!(await input.isVisible({ timeout: 300 }).catch(() => false))) continue;

      const tagName = await input.evaluate(el => el.tagName.toLowerCase()).catch(() => '');
      const inputType = await input.getAttribute('type').catch(() => '') || '';

      if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file'].includes(inputType)) continue;

      if (tagName === 'select') {
        await fillLinkedInSelect(input, profile, filled, log);
        continue;
      }

      // Skip pre-filled
      const currentVal = await input.inputValue().catch(() => '');
      if (currentVal && currentVal.trim().length > 0) continue;

      // Get label text from LinkedIn's label structure
      const identifiers = await getLinkedInFieldIdentifiers(page, modal, input);
      const identifierText = identifiers.join(' ').toLowerCase();

      let matched = false;
      for (const [fieldKey, patterns] of Object.entries(FIELD_PATTERNS)) {
        const value = profileValues[fieldKey];
        if (!value) continue;

        for (const keyword of patterns.keywords) {
          if (identifierText.includes(keyword)) {
            try {
              await input.click({ timeout: 1000 });
              await input.fill(value);
              // For typeahead/autocomplete fields, wait and select first option
              if (identifierText.includes('city') || identifierText.includes('location')) {
                await page.waitForTimeout(800);
                const option = page.locator('.basic-typeahead__selectable:first-child, .typeahead-results li:first-child, [role="option"]:first-child').first();
                if (await option.isVisible({ timeout: 1500 }).catch(() => false)) {
                  await option.click();
                }
              }
              filled.push(fieldKey);
              log(`Filled "${fieldKey}" = "${value.substring(0, 30)}"`);
              matched = true;
            } catch (e) {
              log(`Failed to fill "${fieldKey}": ${e instanceof Error ? e.message : 'error'}`);
            }
            break;
          }
        }
        if (matched) break;
      }

      if (!matched) {
        // Fallback: try matching by input attributes
        const attrMatch = await tryAttributeMatch(input, profileValues);
        if (attrMatch) {
          filled.push(attrMatch.field);
          log(`Filled "${attrMatch.field}" via attribute fallback`);
        } else {
          const label = identifiers[0] || '';
          if (label.trim().length > 2) {
            skipped.push(label.substring(0, 50));
          }
        }
      }
    } catch {}
  }

  // ── Handle LinkedIn radio button groups (screening questions) ──
  await fillLinkedInRadioGroups(page, modal, profile, filled, skipped, log);

  // ── Handle LinkedIn select dropdowns ──
  const selects = modal.locator('select:visible');
  const selectCount = await selects.count().catch(() => 0);
  for (let i = 0; i < selectCount; i++) {
    try {
      const sel = selects.nth(i);
      await fillLinkedInSelect(sel, profile, filled, log);
    } catch {}
  }

  return { filledFields: filled, skippedFields: skipped, totalInputs, totalFilled: filled.length };
}

// ── Helper: Get field identifiers ──
async function getFieldIdentifiers(page: Page, input: Locator): Promise<string[]> {
  const identifiers: string[] = [];

  try {
    // 1. aria-label
    const ariaLabel = await input.getAttribute('aria-label').catch(() => '');
    if (ariaLabel) identifiers.push(ariaLabel);

    // 2. Associated label via 'for' attribute
    const id = await input.getAttribute('id').catch(() => '');
    if (id) {
      const labelEl = page.locator(`label[for="${id}"]`).first();
      const labelText = await labelEl.textContent({ timeout: 500 }).catch(() => '');
      if (labelText) identifiers.push(labelText.trim());
    }

    // 3. Placeholder
    const placeholder = await input.getAttribute('placeholder').catch(() => '');
    if (placeholder) identifiers.push(placeholder);

    // 4. Name attribute
    const name = await input.getAttribute('name').catch(() => '');
    if (name) identifiers.push(name);

    // 5. Parent label text
    const parentLabel = await input.evaluate(el => {
      const label = el.closest('label');
      if (label) return label.textContent?.trim() || '';
      const parent = el.parentElement;
      if (parent) {
        const lbl = parent.querySelector('label, .label, [class*="label"]');
        if (lbl) return lbl.textContent?.trim() || '';
      }
      return '';
    }).catch(() => '');
    if (parentLabel) identifiers.push(parentLabel);
  } catch {}

  return identifiers;
}

// ── Helper: LinkedIn-specific field identifiers ──
async function getLinkedInFieldIdentifiers(page: Page, modal: Locator, input: Locator): Promise<string[]> {
  const identifiers: string[] = [];

  try {
    // 1. aria-label (LinkedIn often uses this)
    const ariaLabel = await input.getAttribute('aria-label').catch(() => '');
    if (ariaLabel) identifiers.push(ariaLabel);

    // 2. Label via for attribute
    const id = await input.getAttribute('id').catch(() => '');
    if (id) {
      const labelEl = modal.locator(`label[for="${id}"]`).first();
      const labelText = await labelEl.textContent({ timeout: 500 }).catch(() => '');
      if (labelText) identifiers.push(labelText.trim());
    }

    // 3. Placeholder
    const placeholder = await input.getAttribute('placeholder').catch(() => '');
    if (placeholder) identifiers.push(placeholder);

    // 4. Closest form group label
    const groupLabel = await input.evaluate(el => {
      // Walk up to find the form group
      let current = el.parentElement;
      for (let i = 0; i < 6 && current; i++) {
        // LinkedIn uses these class patterns for form groups
        const label = current.querySelector('label, .fb-dash-form-element__label, .artdeco-text-input--label, [data-test-form-element-label], span.t-14, span.t-bold, .jobs-easy-apply-form-section__group-title');
        if (label && label.textContent) {
          return label.textContent.trim();
        }
        // Also check for text before the input
        const prevSibling = current.previousElementSibling;
        if (prevSibling && prevSibling.textContent && prevSibling.textContent.trim().length < 100) {
          return prevSibling.textContent.trim();
        }
        current = current.parentElement;
      }
      return '';
    }).catch(() => '');
    if (groupLabel) identifiers.push(groupLabel);

    // 5. Name
    const name = await input.getAttribute('name').catch(() => '');
    if (name) identifiers.push(name);
  } catch {}

  return identifiers;
}

// ── Helper: Attribute-based fallback matching ──
async function tryAttributeMatch(
  input: Locator,
  profileValues: Record<string, string>
): Promise<{ field: string; value: string } | null> {
  const attrMap: Record<string, string[]> = {
    email: ['email'],
    phone: ['phone', 'tel', 'mobile'],
    fullName: ['name', 'full_name', 'fullname'],
    firstName: ['first_name', 'firstname', 'fname'],
    lastName: ['last_name', 'lastname', 'lname'],
    location: ['city', 'location'],
    linkedin: ['linkedin'],
    portfolio: ['website', 'portfolio', 'url'],
    experience: ['experience', 'years'],
  };

  try {
    const name = (await input.getAttribute('name').catch(() => '') || '').toLowerCase();
    const id = (await input.getAttribute('id').catch(() => '') || '').toLowerCase();
    const type = (await input.getAttribute('type').catch(() => '') || '').toLowerCase();
    const autocomplete = (await input.getAttribute('autocomplete').catch(() => '') || '').toLowerCase();

    // Direct type match
    if (type === 'email' && profileValues['email']) {
      await input.fill(profileValues['email']);
      return { field: 'email', value: profileValues['email'] };
    }
    if (type === 'tel' && profileValues['phone']) {
      await input.fill(profileValues['phone']);
      return { field: 'phone', value: profileValues['phone'] };
    }

    // Autocomplete match
    if (autocomplete === 'email' && profileValues['email']) {
      await input.fill(profileValues['email']);
      return { field: 'email', value: profileValues['email'] };
    }
    if (autocomplete === 'tel' && profileValues['phone']) {
      await input.fill(profileValues['phone']);
      return { field: 'phone', value: profileValues['phone'] };
    }
    if (autocomplete === 'name' && profileValues['fullName']) {
      await input.fill(profileValues['fullName']);
      return { field: 'fullName', value: profileValues['fullName'] };
    }

    // Name/ID pattern match
    for (const [fieldKey, patterns] of Object.entries(attrMap)) {
      const value = profileValues[fieldKey];
      if (!value) continue;
      for (const pattern of patterns) {
        if (name.includes(pattern) || id.includes(pattern)) {
          await input.fill(value);
          return { field: fieldKey, value };
        }
      }
    }
  } catch {}

  return null;
}

// ── Helper: Fill select dropdowns ──
async function fillSelectDropdowns(
  page: Page,
  profile: CandidateProfile,
  filled: string[],
  skipped: string[],
  log: (msg: string) => void
) {
  const selects = page.locator('select:visible');
  const count = await selects.count().catch(() => 0);

  for (let i = 0; i < count; i++) {
    try {
      const sel = selects.nth(i);
      if (!(await sel.isVisible({ timeout: 300 }).catch(() => false))) continue;

      const id = await sel.getAttribute('id').catch(() => '') || '';
      const name = await sel.getAttribute('name').catch(() => '') || '';
      const ariaLabel = await sel.getAttribute('aria-label').catch(() => '') || '';
      const combined = `${id} ${name} ${ariaLabel}`.toLowerCase();

      const options = await sel.locator('option').allTextContents().catch(() => []);
      const selectedValue = await sel.inputValue().catch(() => '');

      // Skip if already has a non-default selection
      if (selectedValue && selectedValue !== '' && options.indexOf(selectedValue) > 0) continue;

      if (combined.includes('country') || combined.includes('phone') && combined.includes('code')) {
        // Try to select India or relevant country
        const indiaOption = options.find(o => o.includes('India') || o.includes('+91'));
        if (indiaOption) {
          await sel.selectOption({ label: indiaOption });
          filled.push('country_code');
          log('Selected country code');
        }
      } else if (combined.includes('authorization') || combined.includes('visa') || combined.includes('work')) {
        const yesOption = options.find(o => o.toLowerCase().includes('yes') || o.toLowerCase().includes('authorized'));
        if (yesOption) {
          await sel.selectOption({ label: yesOption });
          filled.push('work_authorization');
          log('Selected work authorization');
        }
      }
    } catch {}
  }
}

// ── Helper: Fill radio buttons ──
async function fillRadioButtons(
  page: Page,
  profile: CandidateProfile,
  filled: string[],
  skipped: string[],
  log: (msg: string) => void
) {
  // Find all fieldsets or radio groups
  const fieldsets = page.locator('fieldset:visible, [role="radiogroup"]:visible, .fb-dash-form-element:visible');
  const count = await fieldsets.count().catch(() => 0);

  for (let i = 0; i < count; i++) {
    try {
      const group = fieldsets.nth(i);
      if (!(await group.isVisible({ timeout: 300 }).catch(() => false))) continue;

      const legend = await group.locator('legend, .fb-dash-form-element__label, label, span.t-14').first().textContent({ timeout: 500 }).catch(() => '');
      if (!legend) continue;

      const questionText = legend.toLowerCase();

      for (const [key, config] of Object.entries(SCREENING_YES_NO)) {
        const matches = config.keywords.some(kw => questionText.includes(kw));
        if (!matches) continue;

        const answer = config.answer(profile);
        if (!answer) {
          skipped.push(`Screening Q: ${legend.substring(0, 50)}`);
          log(`Skipped screening question (no safe answer): "${legend.substring(0, 60)}"`);
          continue;
        }

        // Find the radio button matching the answer
        const radios = group.locator('input[type="radio"]');
        const radioCount = await radios.count().catch(() => 0);

        for (let j = 0; j < radioCount; j++) {
          const radio = radios.nth(j);
          const radioLabel = await radio.evaluate(el => {
            const label = el.closest('label') || el.parentElement?.querySelector('label') || el.parentElement;
            return label?.textContent?.trim().toLowerCase() || '';
          }).catch(() => '');

          if (radioLabel.includes(answer)) {
            await radio.click();
            filled.push(`screening_${key}`);
            log(`Answered screening "${legend.substring(0, 40)}" = ${answer}`);
            break;
          }
        }
        break;
      }
    } catch {}
  }
}

// ── Helper: LinkedIn-specific select filling ──
async function fillLinkedInSelect(
  sel: Locator,
  profile: CandidateProfile,
  filled: string[],
  log: (msg: string) => void
) {
  try {
    const selectedValue = await sel.inputValue().catch(() => '');
    const options = await sel.locator('option').allTextContents().catch(() => []);

    // Skip if already has a selection (not default/empty)
    if (selectedValue && selectedValue !== '') {
      const selectedIdx = options.findIndex(o => o.trim() === selectedValue.trim());
      if (selectedIdx > 0) return; // Already selected a real option
    }

    const ariaLabel = (await sel.getAttribute('aria-label').catch(() => '') || '').toLowerCase();
    const id = (await sel.getAttribute('id').catch(() => '') || '').toLowerCase();
    const name = (await sel.getAttribute('name').catch(() => '') || '').toLowerCase();
    const combined = `${ariaLabel} ${id} ${name}`;

    if (combined.includes('country') || combined.includes('phone')) {
      const indiaOption = options.find(o => o.includes('India') || o.includes('+91'));
      if (indiaOption) {
        await sel.selectOption({ label: indiaOption });
        filled.push('country_code');
        log('Selected country/phone code');
      }
    }
  } catch {}
}

// ── Helper: LinkedIn radio groups ──
async function fillLinkedInRadioGroups(
  page: Page,
  modal: Locator,
  profile: CandidateProfile,
  filled: string[],
  skipped: string[],
  log: (msg: string) => void
) {
  const fieldsets = modal.locator('fieldset:visible, [role="radiogroup"]:visible, .fb-dash-form-element:visible');
  const count = await fieldsets.count().catch(() => 0);

  for (let i = 0; i < count; i++) {
    try {
      const group = fieldsets.nth(i);
      if (!(await group.isVisible({ timeout: 300 }).catch(() => false))) continue;

      // Check if this group contains radio buttons
      const radios = group.locator('input[type="radio"]');
      const radioCount = await radios.count().catch(() => 0);
      if (radioCount === 0) continue;

      // Get the question text
      const legend = await group.locator('legend, label:first-of-type, span.t-14:first-of-type, .fb-dash-form-element__label').first().textContent({ timeout: 500 }).catch(() => '');
      if (!legend) continue;

      const questionText = legend.toLowerCase();

      for (const [key, config] of Object.entries(SCREENING_YES_NO)) {
        const matches = config.keywords.some(kw => questionText.includes(kw));
        if (!matches) continue;

        const answer = config.answer(profile);
        if (!answer) {
          skipped.push(`Screening: ${legend.substring(0, 50)}`);
          log(`Skipped screening (no safe answer): "${legend.substring(0, 60)}"`);
          continue;
        }

        for (let j = 0; j < radioCount; j++) {
          const radio = radios.nth(j);
          const radioLabel = await radio.evaluate(el => {
            const label = el.closest('label') || el.parentElement?.querySelector('label') || el.parentElement;
            return label?.textContent?.trim().toLowerCase() || '';
          }).catch(() => '');

          if (radioLabel.includes(answer)) {
            await radio.click();
            filled.push(`screening_${key}`);
            log(`Answered screening "${legend.substring(0, 40)}" = ${answer}`);
            break;
          }
        }
        break;
      }
    } catch {}
  }
}

// ── Helper: Upload resume file (generic forms) ──
async function uploadResumeFile(page: Page, resumePath: string, log: (msg: string) => void) {
  try {
    const fileInputs = page.locator('input[type="file"]:not([disabled])');
    const count = await fileInputs.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const input = fileInputs.nth(i);
      const accept = (await input.getAttribute('accept').catch(() => '') || '').toLowerCase();
      const name = (await input.getAttribute('name').catch(() => '') || '').toLowerCase();
      const ariaLabel = (await input.getAttribute('aria-label').catch(() => '') || '').toLowerCase();
      const combined = `${accept} ${name} ${ariaLabel}`;
      const isResume = combined.includes('resume') || combined.includes('cv') || combined.includes('.pdf') ||
        combined.includes('.doc') || combined.includes('application') || count === 1;
      if (isResume) {
        await input.setInputFiles(resumePath);
        log(`Uploaded resume: ${resumePath}`);
        return;
      }
    }
  } catch (e) {
    log(`Resume upload failed: ${e instanceof Error ? e.message : 'error'}`);
  }
}

// ── Helper: Upload resume in LinkedIn modal ──
async function uploadResumeInModal(page: Page, resumePath: string, log: (msg: string) => void) {
  try {
    const modal = page.locator('.jobs-easy-apply-modal, .artdeco-modal, [data-test-modal]').first();
    const fileInputs = modal.locator('input[type="file"]');
    const count = await fileInputs.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const input = fileInputs.nth(i);
      await input.setInputFiles(resumePath);
      log(`Uploaded resume to LinkedIn modal: ${resumePath}`);
      await page.waitForTimeout(1000);
      return;
    }
  } catch (e) {
    log(`Resume upload to modal failed: ${e instanceof Error ? e.message : 'error'}`);
  }
}
