import type { BrowserContext, ElementHandle, Page } from 'playwright';
import type { GeminiService } from '../../ai/geminiService.js';
import type { BrowserManager } from '../browserManager.js';
import { normalizeJobUrl } from '../../db/database.js';
import type { AppSettings, CandidateProfile, CvRecord, DiscoveredJob, Opportunity } from '../../../shared/types.js';
import {
  delay,
  findButtonByText,
  parseLocationText,
  PendingApplyPages,
  runConfirmPendingSubmit,
  runInSiteApplyFlow,
  tryGotoWithWallGuard,
} from './adapterShared.js';
import type { ApplyExecutionResult } from './adapterShared.js';

// Pinned import paths for the adapter contracts (see brief).
export { decideEasyApplyStepAction } from './adapterShared.js';
export type { ApplyExecutionResult } from './adapterShared.js';

// Modern LinkedIn iş araması yüzeyi /jobs/search-results/ ("AI search") rotasıdır;
// klasik /jobs/search/ URL'si artık tek ilanlık jobs-home deneyimine yönlenir.
const LINKEDIN_SEARCH_URL = 'https://www.linkedin.com/jobs/search-results/';
const LINKEDIN_JOB_CARD_SELECTOR = 'div.base-card, li.jobs-search-results__list-item, div.job-search-card';
const LINKEDIN_MODAL_SELECTORS = 'div.jobs-easy-apply-modal, div[data-test-modal], div[role="dialog"]';
const LINKEDIN_DETAIL_DESCRIPTION_SELECTOR =
  '.show-more-less-text__text, .jobs-description__content, .description__text';

const LINKEDIN_EASY_APPLY_PATTERNS = [/kolay başvuru/i, /easy apply/i];
const LINKEDIN_SUBMIT_PATTERNS = [/başvuruyu gönder/i, /başvuru gönder/i, /submit application/i, /^submit$/i, /^gönder$/i];
const LINKEDIN_NEXT_PATTERNS = [/sonraki adım/i, /sonraki/i, /next/i, /devam/i, /continue/i, /ileri/i];

const SEARCH_LOAD_TIMEOUT_MS = 30_000;
const DETAIL_LOAD_TIMEOUT_MS = 20_000;
const CARD_WAIT_TIMEOUT_MS = 15_000;
const MODAL_WAIT_TIMEOUT_MS = 10_000;
const BETWEEN_DETAILS_DELAY_MS = 600;
const RAW_DESCRIPTION_MAX_LENGTH = 4000;
const DEFAULT_SCAN_LIMIT = 25;

type LinkedInCardInfo = {
  title: string;
  company: string;
  location: string;
  link: string;
  easyApply: boolean;
  snippet: string;
};

async function readLinkedInCard(card: ElementHandle<Element>): Promise<LinkedInCardInfo> {
  return card.evaluate((element) => {
    const text = (selector: string): string =>
      (element.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const link = element.querySelector(
      'a.base-card__full-link, a[data-control-id], a[href*="/jobs/view/"]',
    ) as HTMLAnchorElement | null;
    return {
      title: text('.base-search-card__title') || text('.job-search-card__title') || text('h3'),
      company:
        text('.base-search-card__subtitle') ||
        text('.job-search-card__subtitle-link') ||
        text('.job-search-card__subtitle') ||
        text('h4'),
      location: text('.job-search-card__location'),
      link: link?.href ?? '',
      easyApply: /kolay başvuru|easy apply/i.test(element.textContent ?? ''),
      snippet: (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 500),
    };
  });
}

/**
 * Çıkış yapılmış ziyaretçileri LinkedIn artık tek ilanlık bir "search-results"
 * sayfasına yönlendiriyor; tam liste oturum açmadan görünmez. Bu durum
 * algılandığında tarama Giriş Bekleniyor'da duraklar (bkz. searchJobs).
 */
async function detectLoggedOutResultsWall(page: Page): Promise<boolean> {
  try {
    if (!page.url().includes('/jobs/search-results/')) return false;
    const evidence = await page
      .evaluate(() => {
        const jobAnchors = document.querySelectorAll('a[href*="/jobs/view/"]').length;
        return { jobAnchors };
      })
      .catch(() => null);
    if (!evidence) return false;
    // En kesin sinyal oturum çerezidir: li_at yoksa ziyaretçi anonimdir ve
    // seyrek (0-1 çapalı) "search-results" sayfası, tam listenin oturum
    // açmadan görünmediği anonim deneyimdir. currentJobId parametresi
    // istemci tarafı yönlendirmeyle sonradan geldiği için güvenilir değildir.
    const cookies = await page.context().cookies('https://www.linkedin.com').catch(() => []);
    const hasSession = cookies.some((cookie) => cookie.name === 'li_at' && cookie.value.length > 0);
    const walled = !hasSession && evidence.jobAnchors <= 1;
    console.warn(
      `[linkedinAdapter] cikis-yapilmis duvar kontrol — jobCapa=${evidence.jobAnchors} oturumVar=${hasSession} sonuc=${walled}`,
    );
    return walled;
  } catch {
    return false;
  }
}

/**
 * Yeni LinkedIn arama arayüzü kart kapsayıcılarında rastgele/karıştırılmış
 * sınıf adları kullanır — kapsayıcı seçicileri bakıma uygun değildir. Stabil
 * sözleşme `/jobs/view/` çapalarıdır: klasik kart seçicileri yetersiz
 * kaldığında liste çapa güdümlü bu yolla tamamlanır.
 */
async function extractJobsFromAnchors(
  page: Page,
  needed: number,
  seenUrls: Set<string>,
  fallbackLocation: string,
): Promise<DiscoveredJob[]> {
  const raw = await page
    .evaluate(() => {
      const out: { href: string; anchorText: string; contextText: string }[] = [];
      for (const anchor of Array.from(document.querySelectorAll('a[href*="/jobs/view/"]')) as HTMLAnchorElement[]) {
        const container = anchor.closest('div, li');
        const contextText = (container?.textContent ?? anchor.textContent ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 500);
        out.push({
          href: anchor.href,
          anchorText: (anchor.textContent ?? '').replace(/\s+/g, ' ').trim(),
          contextText,
        });
      }
      return out;
    })
    .catch(() => [] as { href: string; anchorText: string; contextText: string }[]);

  const jobs: DiscoveredJob[] = [];
  for (const item of raw) {
    if (jobs.length >= needed) break;
    const sourceUrl = normalizeJobUrl(item.href);
    if (!sourceUrl || seenUrls.has(sourceUrl)) continue;
    seenUrls.add(sourceUrl);
    const companyHint = item.contextText
      .replace(item.anchorText, '')
      .replace(/\s+/g, ' ')
      .split('·')[0]
      .trim()
      .slice(0, 80);
    jobs.push({
      title: item.anchorText || 'İlan',
      company: companyHint || item.anchorText,
      city: parseLocationText(item.contextText, fallbackLocation),
      sourceUrl,
      applyMode: /kolay başvuru|easy apply/i.test(item.contextText) ? 'easy_apply' : 'external',
      rawDescription: item.contextText.slice(0, RAW_DESCRIPTION_MAX_LENGTH),
    });
  }
  return jobs;
}

/**
 * LinkedIn adapter. `searchJobs` is strictly read-only: it never clicks Apply
 * and leaves no windows open. `applyToJob` either opens an external listing in
 * a tab for the user, or drives the in-site Easy Apply flow — pausing before
 * the final submit whenever employer-specific screening questions appear.
 */
export class LinkedInAdapter {
  private readonly pendingPages = new PendingApplyPages();

  constructor(
    private readonly browserManager: BrowserManager,
    private readonly geminiService: GeminiService,
  ) {}

  async searchJobs(params: { keywords: string; location: string; limit?: number }): Promise<DiscoveredJob[]> {
    const limit = params.limit ?? DEFAULT_SCAN_LIMIT;
    return this.browserManager.runExclusive('LinkedIn iş ilanı taraması', async (context) => {
      const jobs: DiscoveredJob[] = [];
      const page = await context.newPage();
      try {
        // /jobs/search-results/ ("AI search") rotası `location` parametresini
        // yok sayıp profil konumuna göre sonuç döndürüyor; konum sorgu metnine
        // de eklenir ("Junior DevOps Engineer Ankara").
        const location = params.location.trim();
        const query =
          location && !params.keywords.toLocaleLowerCase('tr-TR').includes(location.toLocaleLowerCase('tr-TR'))
            ? `${params.keywords} ${location}`
            : params.keywords;
        const searchUrl = `${LINKEDIN_SEARCH_URL}?keywords=${encodeURIComponent(query)}&location=${encodeURIComponent(location)}`;
        const loaded = await tryGotoWithWallGuard(
          page,
          searchUrl,
          this.browserManager,
          'LinkedIn oturumu',
          SEARCH_LOAD_TIMEOUT_MS,
        );
        if (!loaded) {
          throw new Error('LinkedIn arama sayfası açılamadı veya oturum engeli kaldı.');
        }

        // Çıkış yapılmış ziyaretçileri LinkedIn artık tek ilanlık bir
        // "search-results" sayfasına yönlendiriyor ("giriş yap" deneyimi).
        // Bu durumda tarama, tasarlandığı gibi Giriş Bekleniyor'da duraklar;
        // kullanıcı Playwright penceresinden bir kez giriş yaptıktan sonra
        // arama sayfası yeniden yüklenir ve tam liste okunur.
        if (await detectLoggedOutResultsWall(page)) {
          await this.browserManager.waitForUserLogin(
            'LinkedIn: ilan listesini görmek için açık tarayıcı penceresinde oturum açın, ardından panelden devam edin.',
          );
          const reloaded = await tryGotoWithWallGuard(
            page,
            searchUrl,
            this.browserManager,
            'LinkedIn oturumu',
            SEARCH_LOAD_TIMEOUT_MS,
          );
          if (!reloaded) {
            throw new Error('Giriş sonrası LinkedIn arama sayfası yeniden açılamadı.');
          }
        }

        await page.waitForSelector(LINKEDIN_JOB_CARD_SELECTOR, { timeout: CARD_WAIT_TIMEOUT_MS }).catch(() => undefined);
        const cards = await page.$$(LINKEDIN_JOB_CARD_SELECTOR);
        const seenUrls = new Set<string>();
        for (const card of cards) {
          if (jobs.length >= limit) break;
          const info = await readLinkedInCard(card).catch(() => null);
          if (!info || !info.link) continue;
          const sourceUrl = normalizeJobUrl(info.link);
          if (!sourceUrl || seenUrls.has(sourceUrl)) continue;
          seenUrls.add(sourceUrl);
          jobs.push({
            title: info.title || 'İlan',
            company: info.company,
            city: parseLocationText(info.location, params.location),
            sourceUrl,
            applyMode: info.easyApply ? 'easy_apply' : 'external',
            rawDescription: info.snippet,
          });
        }
        if (jobs.length < limit) {
          // Yeni arayüzde kart kapsayıcıları rastgele sınıflara sahip olabilir;
          // /jobs/view/ çapaları stabil sözleşme olduğundan yedek yol bunlar.
          const anchored = await extractJobsFromAnchors(page, limit - jobs.length, seenUrls, params.location).catch(
            () => [] as DiscoveredJob[],
          );
          jobs.push(...anchored);
        }
        if (jobs.length === 0) {
          // Canlı ayarlama göstergesi: oturum duvarı / boş sonuç / değişen
          // biçimlendirme ayrımını loglara taşır.
          const pageUrl = page.url();
          const pageTitle = await page.title().catch(() => '');
          const anchorEvidence = cards.length
            ? ''
            : await page
                .evaluate(() => {
                  const anchors = Array.from(document.querySelectorAll('a[href*="/jobs/view/"]')).slice(0, 4);
                  return anchors
                    .map((anchor) => {
                      const parent = anchor.closest('div, li');
                      const cls = (parent?.className?.toString() ?? '').slice(0, 90);
                      return `[${cls}] ${(anchor as HTMLAnchorElement).href.slice(0, 110)}`;
                    })
                    .join(' || ');
                })
                .catch(() => '');
          console.warn(
            `[linkedinAdapter] 0 ilan çıkarıldı — url=${pageUrl} başlık="${pageTitle}" kartSayısı=${cards.length} capalar="${anchorEvidence}"`,
          );
        }
      } finally {
        await page.close().catch(() => undefined);
      }

      // Read-only enrichment: fetch each listing's full description. Never
      // clicks Apply; a failed detail fetch just keeps the card snippet.
      for (const job of jobs) {
        await this.enrichWithDetailPage(context, job);
        await delay(BETWEEN_DETAILS_DELAY_MS);
      }
      return jobs;
    });
  }

  async applyToJob(params: {
    opportunity: Opportunity;
    cv: CvRecord;
    profile: CandidateProfile;
    settings: AppSettings;
  }): Promise<ApplyExecutionResult> {
    const { opportunity, cv, profile, settings } = params;

    if (opportunity.applyMode === 'external') {
      return this.browserManager.runExclusive('LinkedIn harici başvuru açma', async (context) => {
        const page = await context.newPage();
        const loaded = await tryGotoWithWallGuard(
          page,
          opportunity.sourceUrl,
          this.browserManager,
          'LinkedIn oturumu',
          DETAIL_LOAD_TIMEOUT_MS,
        );
        if (!loaded) {
          await page.close().catch(() => undefined);
          throw new Error('İlan sayfası açılamadı veya oturum engeli kaldı.');
        }
        await page.bringToFront();
        return { outcome: 'opened_external', message: 'Başvuru, harici site için sekmede açıldı.' };
      });
    }

    return this.browserManager.runExclusive('LinkedIn Kolay Başvuru', async (context) => {
      const page = await context.newPage();
      let keepOpen = false;
      try {
        const loaded = await tryGotoWithWallGuard(
          page,
          opportunity.sourceUrl,
          this.browserManager,
          'LinkedIn oturumu',
          DETAIL_LOAD_TIMEOUT_MS,
        );
        if (!loaded) {
          throw new Error('İlan sayfası açılamadı veya oturum engeli kaldı.');
        }

        const easyApplyButton = await findButtonByText(page, LINKEDIN_EASY_APPLY_PATTERNS);
        if (!easyApplyButton) {
          // In-site listing whose apply button never appeared: throwing (with
          // the tab kept open in front) routes the opportunity to 'failed'
          // with this message, staying retryable — never a terminal
          // 'completed' for an application that was never submitted.
          keepOpen = true;
          await page.bringToFront();
          throw new Error('Kolay Başvuru butonu bulunamadı; ilan sekmede açık, manuel başvurabilirsiniz.');
        }
        await easyApplyButton.click({ timeout: 5000 });

        const modalVisible = await page
          .waitForSelector(LINKEDIN_MODAL_SELECTORS, { state: 'visible', timeout: MODAL_WAIT_TIMEOUT_MS })
          .then(() => true)
          .catch(() => false);
        if (!modalVisible) {
          keepOpen = true;
          await page.bringToFront();
          throw new Error('Kolay Başvuru penceresi açılamadı; ilan sekmede açık, manuel tamamlayabilirsiniz.');
        }

        const result = await runInSiteApplyFlow({
          page,
          modalSelector: LINKEDIN_MODAL_SELECTORS,
          submitPatterns: LINKEDIN_SUBMIT_PATTERNS,
          nextPatterns: LINKEDIN_NEXT_PATTERNS,
          wallReason: 'LinkedIn oturumu',
          browserManager: this.browserManager,
          geminiService: this.geminiService,
          pendingPages: this.pendingPages,
          opportunity,
          cv,
          profile,
          settings,
        });
        if (result.outcome !== 'submitted') keepOpen = true;
        return result;
      } finally {
        if (!keepOpen) await page.close().catch(() => undefined);
      }
    });
  }

  async confirmPendingSubmit(opportunityId: number): Promise<void> {
    await this.browserManager.runExclusive('LinkedIn başvuru gönderme onayı', async () => {
      await runConfirmPendingSubmit({
        opportunityId,
        submitPatterns: LINKEDIN_SUBMIT_PATTERNS,
        nextPatterns: LINKEDIN_NEXT_PATTERNS,
        wallReason: 'LinkedIn oturumu',
        browserManager: this.browserManager,
        pendingPages: this.pendingPages,
      });
    });
  }

  private async enrichWithDetailPage(context: BrowserContext, job: DiscoveredJob): Promise<void> {
    const page = await context.newPage();
    try {
      const loaded = await tryGotoWithWallGuard(
        page,
        job.sourceUrl,
        this.browserManager,
        'LinkedIn oturumu',
        DETAIL_LOAD_TIMEOUT_MS,
      );
      if (!loaded) return;
      const detail = await page
        .evaluate((descriptionSelector: string) => {
          const bodyText = document.body?.innerText ?? '';
          const descriptionElement =
            document.querySelector(descriptionSelector) ?? document.querySelector('main') ?? document.body;
          return {
            description: (descriptionElement?.textContent ?? '').replace(/\s+/g, ' ').trim(),
            easyApply: /kolay başvuru|easy apply/i.test(bodyText),
          };
        }, LINKEDIN_DETAIL_DESCRIPTION_SELECTOR)
        .catch(() => null);
      if (!detail) return;
      if (detail.description) job.rawDescription = detail.description.slice(0, RAW_DESCRIPTION_MAX_LENGTH);
      if (detail.easyApply) job.applyMode = 'easy_apply';
    } finally {
      await page.close().catch(() => undefined);
    }
  }
}
