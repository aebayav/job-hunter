import type { Locator, Page } from 'playwright';
import { detectAuthOrCaptchaWall } from '../browserManager.js';
import type { BrowserManager } from '../browserManager.js';
import type { GeminiService } from '../../ai/geminiService.js';
import type {
  AppSettings,
  CandidateProfile,
  CvRecord,
  Opportunity,
  ScreeningQuestionItem,
} from '../../../shared/types.js';

/** Result contract shared by both job-platform adapters. */
export interface ApplyExecutionResult {
  outcome: 'submitted' | 'paused_for_review' | 'opened_external';
  questions?: ScreeningQuestionItem[];
  message: string;
}

export type EasyApplyStepAction = 'pause_for_review' | 'submit_immediately';

/**
 * Never auto-submit when employer-specific custom questions were detected; when
 * no submit button is available, pausing is the only safe outcome.
 */
export function decideEasyApplyStepAction(input: {
  hasSubmitButton: boolean;
  customQuestionsDetected: boolean;
}): EasyApplyStepAction {
  if (input.customQuestionsDetected) return 'pause_for_review';
  return input.hasSubmitButton ? 'submit_immediately' : 'pause_for_review';
}

const WALL_RECHECK_ATTEMPTS = 5;
const POST_RESUME_SETTLE_MS = 2000;
const NETWORK_IDLE_TIMEOUT_MS = 8000;
const BUTTON_CLICK_TIMEOUT_MS = 5000;
const STEP_SETTLE_MS = 600;
const MAX_APPLY_STEPS = 12;

export const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function readWallSnapshot(page: Page): Promise<{ url: string; title: string; bodyText: string }> {
  try {
    const [title, bodyText] = await Promise.all([
      page.title().catch(() => ''),
      page.evaluate(() => (document.body?.innerText ?? '').slice(0, 3000)).catch(() => ''),
    ]);
    return { url: page.url(), title, bodyText: bodyText ?? '' };
  } catch {
    return { url: page.url(), title: '', bodyText: '' };
  }
}

/**
 * Detects login/CAPTCHA walls and pauses for the user to intervene WITHOUT any
 * bypass attempt. Resolves false only if the wall persists after several
 * user-resume cycles.
 */
export async function guardPageNotWalled(
  page: Page,
  browserManager: BrowserManager,
  reason: string,
): Promise<boolean> {
  let lastReason = 'oturum/doğrulama engeli';
  for (let attempt = 0; attempt < WALL_RECHECK_ATTEMPTS; attempt++) {
    const verdict = detectAuthOrCaptchaWall(await readWallSnapshot(page));
    if (!verdict.blocked) return true;
    lastReason = verdict.reason ?? lastReason;
    await browserManager.waitForUserLogin(`${reason} — ${lastReason}`);
    await page.waitForTimeout(POST_RESUME_SETTLE_MS).catch(() => undefined);
  }
  return false;
}

/**
 * Best-effort navigation with wall detection. Returns false when the page
 * could not be loaded, or the wall persisted after user-resume attempts.
 */
export async function tryGotoWithWallGuard(
  page: Page,
  url: string,
  browserManager: BrowserManager,
  reason: string,
  timeoutMs: number,
): Promise<boolean> {
  try {
    await page.goto(url, { timeout: timeoutMs, waitUntil: 'domcontentloaded' });
  } catch {
    return false;
  }
  await page.waitForLoadState('networkidle', { timeout: NETWORK_IDLE_TIMEOUT_MS }).catch(() => undefined);
  return guardPageNotWalled(page, browserManager, reason);
}

/** "Ankara, Türkiye" → "Ankara"; "İstanbul (Avr.)" → "İstanbul". */
export function parseLocationText(rawLocation: string, fallback: string): string {
  const primary = (rawLocation ?? '').split(',')[0] ?? '';
  const withoutParenthetical = primary.replace(/\s*\([^)]*\)\s*$/, '').trim();
  return withoutParenthetical.length > 0 ? withoutParenthetical : fallback;
}

export type HeldApplyPage = { page: Page; rootSelector: string };

/** Pages kept open between paused_for_review and confirmPendingSubmit. */
export class PendingApplyPages {
  private readonly held = new Map<number, HeldApplyPage>();

  hold(opportunityId: number, entry: HeldApplyPage): void {
    this.held.set(opportunityId, entry);
    entry.page.once('close', () => {
      const current = this.held.get(opportunityId);
      if (current === entry) {
        this.held.delete(opportunityId);
      }
    });
  }

  take(opportunityId: number): HeldApplyPage | undefined {
    const entry = this.held.get(opportunityId);
    this.held.delete(opportunityId);
    return entry;
  }
}

/** Scopes an inner selector to every comma-separated part of a root selector. */
function scopeSelector(rootSelector: string, innerSelector: string): string {
  return rootSelector
    .split(',')
    .map((part) => `${part.trim()} ${innerSelector}`)
    .join(', ');
}

export async function findButtonByText(
  page: Page,
  patterns: RegExp[],
  rootSelector = 'body',
): Promise<Locator | null> {
  const buttons = page.locator(
    scopeSelector(rootSelector, 'button, input[type="submit"], a[role="button"], a[class*="btn"]'),
  );
  const count = await buttons.count().catch(() => 0);
  for (let index = 0; index < count; index++) {
    const candidate = buttons.nth(index);
    if (!(await candidate.isVisible().catch(() => false))) continue;
    if (await candidate.isDisabled().catch(() => true)) continue;
    let text = ((await candidate.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
    if (!text) {
      // Icon-only buttons (e.g. LinkedIn's Easy Apply) carry their label in
      // aria-label rather than text content.
      text = ((await candidate.getAttribute('aria-label').catch(() => null)) ?? '').replace(/\s+/g, ' ').trim();
    }
    if (!text) continue;
    if (patterns.some((pattern) => pattern.test(text))) return candidate;
  }
  return null;
}

const SUBMIT_SUCCESS_PATTERN =
  /başvuru (?:gönderildi|iletildi|alındı|tamamlandı)|başvurunuz (?:alındı|iletildi|gönderildi)|application (?:has been |was )?(?:submitted|sent)|successfully applied/i;

/**
 * After clicking submit: either the dialog detaches, disappears, or shows a
 * confirmation text. Anything else means the site blocked the submission
 * (typically client-side validation over unanswered required questions).
 */
export async function waitForSubmitSettled(page: Page, rootSelector: string): Promise<'submitted' | 'blocked'> {
  const detached = await page
    .waitForSelector(rootSelector, { state: 'detached', timeout: 6000 })
    .then(() => true)
    .catch(() => false);
  if (detached) return 'submitted';
  if ((await page.locator(rootSelector).count().catch(() => 0)) === 0) return 'submitted';
  const rootText = (await page.locator(rootSelector).first().textContent({ timeout: 2000 }).catch(() => '')) ?? '';
  if (SUBMIT_SUCCESS_PATTERN.test(rootText)) return 'submitted';
  return 'blocked';
}

const MODAL_DISMISS_PATTERNS = [/^(tamam|kapat|close|done|bitti|bitir|vazgeç|vazgec|discard|son)\s*$/i];

export async function dismissModalBestEffort(page: Page, rootSelector: string): Promise<void> {
  const dismissButton = await findButtonByText(page, MODAL_DISMISS_PATTERNS, rootSelector);
  if (dismissButton) {
    await dismissButton.click({ timeout: 4000 }).catch(() => undefined);
    return;
  }
  if ((await page.locator(rootSelector).count().catch(() => 0)) > 0) {
    await page.keyboard.press('Escape').catch(() => undefined);
  }
}

export async function uploadCvFile(page: Page, rootSelector: string, filePath: string): Promise<boolean> {
  const fileInput = page.locator(scopeSelector(rootSelector, 'input[type="file"]')).first();
  if ((await fileInput.count().catch(() => 0)) === 0) return false;
  await fileInput.setInputFiles(filePath, { timeout: 10000 });
  return true;
}

const STANDARD_CONTACT_SUBSTRING_PATTERN =
  '(telefon|phone|gsm|cep\\s*tel|e-?posta|e-?mail|eposta|önyaz|ön\\s*yaz|on\\s*yaz|cover\\s*letter|motivation)';
const STANDARD_CONTACT_EXACT_PATTERN =
  '^\\s*(ad(ınız)?\\s*(soyad(ınız)?)?|ad\\s*soyad|isim|full\\s*name|first\\s*name|last\\s*name|name|şehir|sehir|city|konum|location|ülke|ulke|country|posta\\s*kodu|postal\\s*code|zip)\\s*$';

export interface ExtractedQuestionField {
  kind: 'text' | 'textarea' | 'select' | 'radio' | 'checkbox';
  label: string;
  options: string[];
  value: string;
}

type FormFieldWalkMode = 'extract-custom' | 'fill-custom' | 'fill-standard';

type FormFieldWalkPayload = {
  rootSelector: string;
  mode: FormFieldWalkMode;
  standardSubstringPattern: string;
  standardExactPattern: string;
  customAnswers: { question: string; answer: string }[];
  standardValues: { fullName: string; email: string; phone: string; city: string; coverLetter: string };
};

/**
 * One deterministic DOM walk over an apply form, shared by three modes:
 *  - extract-custom: list employer-specific screening fields (label + options)
 *  - fill-custom:     write Gemini answers into those same fields, in the same
 *                    order, matched by question text first and index second
 *  - fill-standard:   fill phone/email/name/city + cover letter into the
 *                    standard contact fields, never overwriting existing values
 *
 * Fields whose label matches the standard contact set (phone, email, name,
 * city, cover letter, CV upload by input type) are never treated as custom
 * screening questions, so only genuinely employer-specific questions are
 * surfaced for review.
 */
const formFieldWalk = (payload: FormFieldWalkPayload): ExtractedQuestionField[] => {
  const root = document.querySelector(payload.rootSelector) ?? document.body;
  const standardSubstring = new RegExp(payload.standardSubstringPattern, 'i');
  const standardExact = new RegExp(payload.standardExactPattern, 'i');
  const isStandardLabel = (label: string): boolean =>
    label.trim().length === 0 || standardSubstring.test(label) || standardExact.test(label);

  const isRendered = (element: Element): boolean => element.getClientRects().length > 0;
  const normalize = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();

  const labelFor = (element: Element): string => {
    const control = element as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const ariaLabel = control.getAttribute('aria-label');
    if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();
    const labelledBy = control.getAttribute('aria-labelledby');
    if (labelledBy) {
      const label = document.getElementById(labelledBy);
      const text = normalize(label?.textContent);
      if (text) return text;
    }
    if (control.id) {
      const label = document.querySelector(`label[for="${CSS.escape(control.id)}"]`);
      const text = normalize(label?.textContent);
      if (text) return text;
    }
    const wrappingLabel = element.closest('label');
    if (wrappingLabel) {
      const clone = wrappingLabel.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('input, select, textarea, button').forEach((nested) => nested.remove());
      const text = normalize(clone.textContent);
      if (text) return text;
    }
    const legendText = normalize(element.closest('fieldset')?.querySelector('legend')?.textContent);
    if (legendText) return legendText;
    const containerLabel = element.closest('div')?.querySelector('label, legend, [data-test-form-builder-label]');
    const containerText = normalize(containerLabel?.textContent);
    if (containerText) return containerText;
    const placeholder = control.getAttribute('placeholder');
    if (placeholder && placeholder.trim()) return placeholder.trim();
    return control.getAttribute('name') ?? control.id ?? '';
  };

  const writeValue = (control: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
    const prototype =
      control instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    if (setter) setter.call(control, value);
    else control.value = value;
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const optionMatching = (options: string[], answer: string): string | null => {
    const normalized = answer.trim().toLowerCase();
    if (!normalized) return null;
    const exact = options.find((option) => option.trim().toLowerCase() === normalized);
    if (exact) return exact;
    return (
      options.find(
        (option) =>
          option.trim().length > 0 &&
          (option.trim().toLowerCase().includes(normalized) || normalized.includes(option.trim().toLowerCase())),
      ) ?? null
    );
  };

  const fields: ExtractedQuestionField[] = [];
  let customIndex = 0;

  const answerForCustomField = (field: ExtractedQuestionField): { question: string; answer: string } | undefined => {
    const question =
      field.options.length > 0 ? `${field.label} (Seçenekler: ${field.options.join(' / ')})` : field.label;
    return payload.customAnswers.find((entry) => entry.question === question) ?? payload.customAnswers[customIndex];
  };

  const textControls: (HTMLInputElement | HTMLTextAreaElement)[] = [];
  for (const input of Array.from(root.querySelectorAll<HTMLInputElement>('input'))) {
    const type = (input.getAttribute('type') ?? 'text').toLowerCase();
    if (['file', 'hidden', 'button', 'submit', 'reset', 'image', 'radio', 'checkbox'].includes(type)) continue;
    if (!isRendered(input)) continue;
    textControls.push(input);
  }
  for (const textarea of Array.from(root.querySelectorAll<HTMLTextAreaElement>('textarea'))) {
    if (!isRendered(textarea)) continue;
    textControls.push(textarea);
  }

  for (const control of textControls) {
    const label = labelFor(control);
    if (isStandardLabel(label)) {
      if (payload.mode === 'fill-standard') {
        if (control instanceof HTMLTextAreaElement) {
          if (payload.standardValues.coverLetter.trim() && control.value.trim().length === 0) {
            writeValue(control, payload.standardValues.coverLetter);
          }
          continue;
        }
        if (control.value.trim().length > 0) continue;
        if (/(telefon|phone|gsm|cep\s*tel)/i.test(label) && payload.standardValues.phone) {
          writeValue(control, payload.standardValues.phone);
        } else if (/(e-?posta|e-?mail|eposta)/i.test(label) && payload.standardValues.email) {
          writeValue(control, payload.standardValues.email);
        } else if (standardExact.test(label) && /(ad|isim|name)/i.test(label) && payload.standardValues.fullName) {
          writeValue(control, payload.standardValues.fullName);
        } else if (standardExact.test(label) && /(şehir|sehir|city|konum|location)/i.test(label) && payload.standardValues.city) {
          writeValue(control, payload.standardValues.city);
        }
      }
      continue;
    }
    const field: ExtractedQuestionField = {
      kind: control instanceof HTMLTextAreaElement ? 'textarea' : 'text',
      label,
      options: [],
      value: control.value ?? '',
    };
    if (payload.mode === 'fill-custom') {
      const answer = answerForCustomField(field)?.answer ?? '';
      if (answer.trim()) writeValue(control, answer);
    } else if (payload.mode === 'extract-custom') {
      fields.push(field);
    }
    customIndex += 1;
  }

  for (const select of Array.from(root.querySelectorAll<HTMLSelectElement>('select'))) {
    if (!isRendered(select)) continue;
    const options = Array.from(select.options)
      .map((option) => normalize(option.textContent))
      .filter((optionText) => optionText.length > 0);
    if (options.length === 0) continue;
    const label = labelFor(select);
    if (isStandardLabel(label)) continue;
    const field: ExtractedQuestionField = { kind: 'select', label, options, value: select.value ?? '' };
    if (payload.mode === 'fill-custom') {
      const matched = optionMatching(options, answerForCustomField(field)?.answer ?? '');
      if (matched) {
        const optionIndex = Array.from(select.options).findIndex(
          (option) => normalize(option.textContent) === matched,
        );
        if (optionIndex >= 0) {
          select.selectedIndex = optionIndex;
          select.dispatchEvent(new Event('input', { bubbles: true }));
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    } else if (payload.mode === 'extract-custom') {
      fields.push(field);
    }
    customIndex += 1;
  }

  const radioGroups = new Map<string, HTMLInputElement[]>();
  for (const radio of Array.from(root.querySelectorAll<HTMLInputElement>('input[type="radio"]'))) {
    const key = radio.name || `value:${radio.value}`;
    const group = radioGroups.get(key) ?? [];
    group.push(radio);
    radioGroups.set(key, group);
  }
  for (const group of Array.from(radioGroups.values())) {
    const first = group[0];
    const container = first?.closest('div, fieldset, li');
    const groupRendered = group.some((radio) => isRendered(radio)) || (container ? isRendered(container) : false);
    if (!groupRendered) continue;
    const groupLabel = labelFor(first);
    if (groupLabel.trim().length === 0) continue;
    const options = group.map((radio) => {
      const ownLabel = labelFor(radio);
      return ownLabel && ownLabel !== groupLabel ? ownLabel : radio.value;
    });
    const field: ExtractedQuestionField = {
      kind: 'radio',
      label: groupLabel,
      options,
      value: group.find((radio) => radio.checked)?.value ?? '',
    };
    if (payload.mode === 'fill-custom') {
      const answer = answerForCustomField(field)?.answer ?? '';
      const normalized = answer.trim().toLowerCase();
      if (normalized) {
        let target: HTMLInputElement | undefined;
        if (/^(evet|yes|true|onay)/i.test(normalized)) {
          target = group.find((radio, index) => /^(evet|yes|true)/i.test(options[index] ?? radio.value));
        } else if (/^(hayır|hayir|no|false|red)/i.test(normalized)) {
          target = group.find((radio, index) => /^(hayır|hayir|no|false)/i.test(options[index] ?? radio.value));
        }
        if (!target) {
          const matched = optionMatching(options, normalized);
          if (matched) {
            target = group.find((radio, index) => (options[index] ?? radio.value).trim() === matched);
          }
        }
        if (target && !target.checked) target.click();
      }
    } else if (payload.mode === 'extract-custom') {
      fields.push(field);
    }
    customIndex += 1;
  }

  for (const checkbox of Array.from(root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))) {
    if (!isRendered(checkbox)) continue;
    const label = labelFor(checkbox);
    if (label.trim().length === 0) continue;
    const field: ExtractedQuestionField = {
      kind: 'checkbox',
      label,
      options: [],
      value: checkbox.checked ? 'evet' : 'hayır',
    };
    if (payload.mode === 'fill-custom') {
      const normalized = (answerForCustomField(field)?.answer ?? '').trim().toLowerCase();
      if (normalized) {
        if (/^(evet|yes|true|onay)/i.test(normalized)) {
          if (!checkbox.checked) checkbox.click();
        } else if (/^(hayır|hayir|no|false)/i.test(normalized)) {
          if (checkbox.checked) checkbox.click();
        }
      }
    } else if (payload.mode === 'extract-custom') {
      fields.push(field);
    }
    customIndex += 1;
  }

  return fields;
};

export async function extractCustomQuestionFields(page: Page, rootSelector: string): Promise<ExtractedQuestionField[]> {
  return page.evaluate<ExtractedQuestionField[], FormFieldWalkPayload>(formFieldWalk, {
    rootSelector,
    mode: 'extract-custom',
    standardSubstringPattern: STANDARD_CONTACT_SUBSTRING_PATTERN,
    standardExactPattern: STANDARD_CONTACT_EXACT_PATTERN,
    customAnswers: [],
    standardValues: { fullName: '', email: '', phone: '', city: '', coverLetter: '' },
  });
}

export async function writeAnswersIntoDom(
  page: Page,
  rootSelector: string,
  customAnswers: { question: string; answer: string }[],
): Promise<void> {
  await page.evaluate<ExtractedQuestionField[], FormFieldWalkPayload>(formFieldWalk, {
    rootSelector,
    mode: 'fill-custom',
    standardSubstringPattern: STANDARD_CONTACT_SUBSTRING_PATTERN,
    standardExactPattern: STANDARD_CONTACT_EXACT_PATTERN,
    customAnswers,
    standardValues: { fullName: '', email: '', phone: '', city: '', coverLetter: '' },
  });
}

export async function fillStandardContactFields(
  page: Page,
  rootSelector: string,
  profile: CandidateProfile,
  coverLetterText: string,
): Promise<void> {
  await page.evaluate<ExtractedQuestionField[], FormFieldWalkPayload>(formFieldWalk, {
    rootSelector,
    mode: 'fill-standard',
    standardSubstringPattern: STANDARD_CONTACT_SUBSTRING_PATTERN,
    standardExactPattern: STANDARD_CONTACT_EXACT_PATTERN,
    customAnswers: [],
    standardValues: {
      fullName: profile.fullName,
      email: profile.email,
      phone: profile.phone,
      city: profile.city,
      coverLetter: coverLetterText,
    },
  });
}

export type InSiteApplyFlowInput = {
  page: Page;
  modalSelector: string;
  submitPatterns: RegExp[];
  nextPatterns: RegExp[];
  wallReason: string;
  browserManager: BrowserManager;
  geminiService: GeminiService;
  pendingPages: PendingApplyPages;
  opportunity: Opportunity;
  cv: CvRecord;
  profile: CandidateProfile;
  settings: AppSettings;
};

/**
 * Drives an already-open in-site apply modal/form: fills contact fields, CV
 * and cover letter; answers custom employer questions via Gemini; and either
 * pauses before the final submit (custom questions present) or submits.
 * NEVER clicks the final submit while custom questions are in play.
 */
export async function runInSiteApplyFlow(input: InSiteApplyFlowInput): Promise<ApplyExecutionResult> {
  const collected: ScreeningQuestionItem[] = [];
  const { page, opportunity, modalSelector } = input;

  for (let step = 0; step < MAX_APPLY_STEPS; step++) {
    if (!(await guardPageNotWalled(page, input.browserManager, input.wallReason))) {
      throw new Error(`${input.wallReason} engeli devam ediyor; başvuru tamamlanamadı.`);
    }

    await fillStandardContactFields(page, modalSelector, input.profile, opportunity.draftBody);
    await uploadCvFile(page, modalSelector, input.cv.filePath);

    const customFields = await extractCustomQuestionFields(page, modalSelector);
    if (customFields.length > 0) {
      const questionsSent = customFields.map((field) => ({
        question:
          field.options.length > 0 ? `${field.label} (Seçenekler: ${field.options.join(' / ')})` : field.label,
        answer: '',
      }));
      let answers: ScreeningQuestionItem[] = [];
      try {
        answers = await input.geminiService.answerScreeningQuestions({
          jobTitle: opportunity.title,
          company: opportunity.company,
          questions: questionsSent,
          cv: input.cv,
          profile: input.profile,
          settings: input.settings,
        });
      } catch {
        // Gemini unavailable → leave the answers empty and let the user
        // complete them manually during review; never auto-submit regardless.
      }
      const answerByQuestion = new Map(answers.map((item) => [item.question, item.answer]));
      const filledAnswers = questionsSent.map((sent, index) => ({
        question: sent.question,
        answer: answerByQuestion.get(sent.question) ?? answers[index]?.answer ?? '',
      }));
      await writeAnswersIntoDom(page, modalSelector, filledAnswers);
      collected.push(...filledAnswers);
    }

    const submitButton = await findButtonByText(page, input.submitPatterns, modalSelector);
    if (submitButton) {
      const action = decideEasyApplyStepAction({
        hasSubmitButton: true,
        customQuestionsDetected: collected.length > 0,
      });
      if (action === 'pause_for_review') {
        input.pendingPages.hold(opportunity.id, { page, rootSelector: modalSelector });
        return {
          outcome: 'paused_for_review',
          questions: collected,
          message: 'Ek sorular dolduruldu; son gönderim için onayınız bekleniyor.',
        };
      }
      await submitButton.click({ timeout: BUTTON_CLICK_TIMEOUT_MS });
      const settled = await waitForSubmitSettled(page, modalSelector);
      if (settled === 'blocked') {
        input.pendingPages.hold(opportunity.id, { page, rootSelector: modalSelector });
        return {
          outcome: 'paused_for_review',
          questions: collected,
          message: 'Gönderim site tarafından engellendi (eksik/geçersiz alan olabilir); sayfayı kontrol edip onaylayın.',
        };
      }
      await dismissModalBestEffort(page, modalSelector);
      return { outcome: 'submitted', message: 'Başvuru site üzerinden gönderildi.' };
    }

    const nextButton = await findButtonByText(page, input.nextPatterns, modalSelector);
    if (!nextButton) {
      input.pendingPages.hold(opportunity.id, { page, rootSelector: modalSelector });
      return {
        outcome: 'paused_for_review',
        questions: collected,
        message: 'Formda ilerleyecek buton bulunamadı; sayfa manuel incelemeniz için açık bırakıldı.',
      };
    }
    await nextButton.click({ timeout: BUTTON_CLICK_TIMEOUT_MS });
    await page.waitForTimeout(STEP_SETTLE_MS).catch(() => undefined);
  }

  input.pendingPages.hold(opportunity.id, { page, rootSelector: modalSelector });
  return {
    outcome: 'paused_for_review',
    questions: collected,
    message: 'Başvuru adımları beklenenden uzun sürdü; sayfa manuel incelemeniz için açık bırakıldı.',
  };
}

export type ConfirmPendingSubmitInput = {
  opportunityId: number;
  submitPatterns: RegExp[];
  nextPatterns: RegExp[];
  wallReason: string;
  browserManager: BrowserManager;
  pendingPages: PendingApplyPages;
};

/**
 * Completes a paused application: brings the held page to the front (so any
 * manual edits the user made stay visible), advances remaining steps, clicks
 * the final submit, and closes the modal. On any failure the page is put back
 * into the pending registry so the user can fix it and confirm again.
 */
export async function runConfirmPendingSubmit(input: ConfirmPendingSubmitInput): Promise<void> {
  const held = input.pendingPages.take(input.opportunityId);
  if (!held) {
    throw new Error(`Bekleyen başvuru sayfası bulunamadı (fırsat ${input.opportunityId}).`);
  }
  const { page, rootSelector } = held;
  if (page.isClosed()) {
    throw new Error(`Bekleyen başvuru sayfası tarayıcıda kapatılmış (fırsat ${input.opportunityId}).`);
  }

  try {
    await page.bringToFront();
    for (let step = 0; step < MAX_APPLY_STEPS; step++) {
      if (!(await guardPageNotWalled(page, input.browserManager, input.wallReason))) {
        throw new Error(`${input.wallReason} engeli devam ediyor; gönderim tamamlanamadı.`);
      }
      const submitButton = await findButtonByText(page, input.submitPatterns, rootSelector);
      if (submitButton) {
        await submitButton.click({ timeout: BUTTON_CLICK_TIMEOUT_MS });
        const settled = await waitForSubmitSettled(page, rootSelector);
        if (settled === 'blocked') {
          throw new Error(
            'Gönderim tamamlanamadı; formda doğrulama hatası veya eksik alan olabilir. Sayfayı kontrol edip tekrar onaylayın.',
          );
        }
        await dismissModalBestEffort(page, rootSelector);
        await page.close().catch(() => undefined);
        return;
      }
      const nextButton = await findButtonByText(page, input.nextPatterns, rootSelector);
      if (!nextButton) {
        throw new Error('Gönder butonu bulunamadı; sayfayı manuel kontrol edin ve tekrar onaylayın.');
      }
      await nextButton.click({ timeout: BUTTON_CLICK_TIMEOUT_MS });
      await page.waitForTimeout(STEP_SETTLE_MS).catch(() => undefined);
    }
    throw new Error('Başvuru adımları tamamlanamadı; sayfayı manuel kontrol edin.');
  } catch (error) {
    input.pendingPages.hold(input.opportunityId, { page, rootSelector });
    throw error;
  }
}
