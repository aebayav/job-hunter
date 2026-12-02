import type { BrowserContext, ElementHandle, Page } from 'playwright';
import type { GeminiService } from '../../ai/geminiService.js';
import type { BrowserManager } from '../browserManager.js';
import { normalizeJobUrl } from '../../db/database.js';
import type { AppSettings, CandidateProfile, CvRecord, DiscoveredJob, Opportunity } from '../../../shared/types.js';
import type { ApplyExecutionResult } from './adapterShared.js';
import {
  delay,
  findButtonByText,
  parseLocationText,
  PendingApplyPages,
  runConfirmPendingSubmit,
  runInSiteApplyFlow,
  tryGotoWithWallGuard,
} from './adapterShared.js';

const KARIYER_SEARCH_URL = 'https://www.kariyer.net/is-ilanlari';
const KARIYER_CARD_LINK_SELECTOR = 'a[data-test="ad-card-item"]';
const KARIYER_MODAL_SELECTORS = 'div[role="dialog"], div.modal, .modal-dialog, .apply-modal';
const KARIYER_DETAIL_DESCRIPTION_SELECTOR =
  '.advert-detail, .job-detail, .is-ilani-detay, .ilan-detay, [data-test="job-detail-text"], .job-description, .description';

const KARIYER_IN_SITE_APPLY_PATTERNS = [/hemen başvur/i, /başvuru yap/i];
const KARIYER_EXTERNAL_MARKER_PATTERN = /site dışı|dış başvuru|kendi web sitesin|şirket sitesin/i;
const KARIYER_SUBMIT_PATTERNS = [/başvuruyu tamamla/i, /başvuruyu gönder/i, /başvuru gönder/i, /^gönder$/i, /^submit$/i];
const KARIYER_NEXT_PATTERNS = [/devam/i, /next/i, /ileri/i, /sonraki/i];

const SEARCH_LOAD_TIMEOUT_MS = 30_000;
const DETAIL_LOAD_TIMEOUT_MS = 20_000;
const CARD_WAIT_TIMEOUT_MS = 12_000;
const APPLY_SETTLE_TIMEOUT_MS = 1000;
const BETWEEN_DETAILS_DELAY_MS = 600;
const RAW_DESCRIPTION_MAX_LENGTH = 4000;
const DEFAULT_SCAN_LIMIT = 25;

const KARIYER_TURKISH_FOLD: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' };

/** "Yazılım Geliştirme" → "yazilim+gelistirme" (Kariyer.net URL slug form). */
function toKariyerSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[çğıöşü]/g, (character) => KARIYER_TURKISH_FOLD[character] ?? character)
    .replace(/[^a-z0-9+\s-]/g, ' ')
    .replace(/\s+/g, '+');
}

type KariyerCardInfo = {
  title: string;
  company: string;
  location: string;
  link: string;
  snippet: string;
};

async function readKariyerCard(card: ElementHandle<Element>): Promise<KariyerCardInfo> {
  return card.evaluate((element) => {
    const anchor = element as HTMLAnchorElement;
    const text = (selector: string): string =>
      (element.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    return {
      title: text('[data-test="ad-card-title"]') || text('.k-ad-card-title'),
      company: text('[data-test="subtitle"]'),
      location: text('[data-test="location"]'),
      link: anchor.href ?? '',
      snippet: (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 500),
    };
  });
}

/**
 * Kariyer.net adapter with the same contract as `LinkedInAdapter`:
 * read-only search, external listings opened in a tab, in-site applies
 * paused for review before the final submit when custom questions appear.
 */
export class KariyerNetAdapter {
  private readonly pendingPages = new PendingApplyPages();

  constructor(
    private readonly browserManager: BrowserManager,
    private readonly geminiService: GeminiService,
  ) {}

  async searchJobs(params: { keywords: string; location: string; limit?: number }): Promise<DiscoveredJob[]> {
    const limit = params.limit ?? DEFAULT_SCAN_LIMIT;
    return this.browserManager.runExclusive('Kariyer.net iş ilanı taraması', async (context) => {
      const jobs: DiscoveredJob[] = [];
      const page = await context.newPage();
      try {
        const loaded = await tryGotoWithWallGuard(
          page,
          KARIYER_SEARCH_URL,
          this.browserManager,
          'Kariyer.net oturumu',
          SEARCH_LOAD_TIMEOUT_MS,
        );
        if (!loaded) {
          throw new Error('Kariyer.net arama sayfası açılamadı veya oturum engeli kaldı.');
        }

        // Kariyer.net's own search form is driven directly (position + city
        // inputs); if that fails, the keyword-slug listing URL is the fallback.
        await this.tryFillSearchForm(page, params.keywords, params.location);
        await page.waitForSelector(KARIYER_CARD_LINK_SELECTOR, { timeout: CARD_WAIT_TIMEOUT_MS }).catch(() => undefined);
        let cards = await page.$$(KARIYER_CARD_LINK_SELECTOR);

        if (cards.length === 0) {
          const slugUrl = `${KARIYER_SEARCH_URL}/${toKariyerSlug(params.keywords)}`;
          const fallbackLoaded = await tryGotoWithWallGuard(
            page,
            slugUrl,
            this.browserManager,
            'Kariyer.net oturumu',
            SEARCH_LOAD_TIMEOUT_MS,
          );
          if (fallbackLoaded) {
            await page
              .waitForSelector(KARIYER_CARD_LINK_SELECTOR, { timeout: CARD_WAIT_TIMEOUT_MS })
              .catch(() => undefined);
            cards = await page.$$(KARIYER_CARD_LINK_SELECTOR);
          }
        }

        const seenUrls = new Set<string>();
        if (cards.length === 0) {
          // Canlı ayarlama göstergesi: 0 kart — duvar mı, boş sonuç mu, değişen
          // biçimlendirme mi ayrımını loglara taşır.
          const pageUrl = page.url();
          const pageTitle = await page.title().catch(() => '');
          const anchorEvidence = await page
            .evaluate(() => {
              const anchors = Array.from(document.querySelectorAll('a[href*="/is-ilanlari/"]')).slice(0, 4);
              return `${anchors.length} adet /is-ilanlari/ capasi — ` + anchors
                .map((a) => (a as HTMLAnchorElement).href.slice(0, 110))
                .join(' || ');
            })
            .catch(() => '');
          console.warn(
            `[kariyernetAdapter] 0 ilan kartı — url=${pageUrl} başlık="${pageTitle}" capalar="${anchorEvidence}"`,
          );
        }
        let readFail = 0;
        let noLink = 0;
        let dedupeSkip = 0;
        for (const card of cards) {
          if (jobs.length >= limit) break;
          const info = await readKariyerCard(card).catch(() => null);
          if (!info) {
            readFail++;
            continue;
          }
          if (!info.link) {
            noLink++;
            continue;
          }
          const sourceUrl = normalizeJobUrl(info.link);
          if (!sourceUrl || seenUrls.has(sourceUrl)) {
            dedupeSkip++;
            continue;
          }
          seenUrls.add(sourceUrl);
          jobs.push({
            title: info.title || 'İlan',
            company: info.company,
            city: parseLocationText(info.location, params.location),
            sourceUrl,
            applyMode: 'external',
            rawDescription: info.snippet,
          });
        }
        if (jobs.length === 0) {
          // Canlı ayarlama göstergesi: kart olup okunamaması ile kart hiç
          // olmaması ayrımı loglara taşınır.
          const pageUrl = page.url();
          const pageTitle = await page.title().catch(() => '');
          const firstCardProbe = cards.length
            ? await cards[0]
                .evaluate((el) => {
                  const anchor = el as HTMLAnchorElement;
                  return `href="${anchor.href.slice(0, 110)}" html="${el.outerHTML.slice(0, 300)}"`;
                })
                .catch(() => '')
            : '';
          console.warn(
            `[kariyernetAdapter] 0 ilan çıkarıldı — url=${pageUrl} başlık="${pageTitle}" kartSayısı=${cards.length} okumaHatasi=${readFail} linksiz=${noLink} dedupe=${dedupeSkip} ilkKart="${firstCardProbe}"`,
          );
        }
      } finally {
        await page.close().catch(() => undefined);
      }

      // Read-only enrichment: pulls the full description and refines the
      // apply mode from the listing's own buttons. Never clicks Apply.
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
      return this.browserManager.runExclusive('Kariyer.net harici başvuru açma', async (context) => {
        const page = await context.newPage();
        const loaded = await tryGotoWithWallGuard(
          page,
          opportunity.sourceUrl,
          this.browserManager,
          'Kariyer.net oturumu',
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

    return this.browserManager.runExclusive('Kariyer.net site içi başvuru', async (context) => {
      const page = await context.newPage();
      let keepOpen = false;
      try {
        const loaded = await tryGotoWithWallGuard(
          page,
          opportunity.sourceUrl,
          this.browserManager,
          'Kariyer.net oturumu',
          DETAIL_LOAD_TIMEOUT_MS,
        );
        if (!loaded) {
          throw new Error('İlan sayfası açılamadı veya oturum engeli kaldı.');
        }

        const applyButton = await findButtonByText(page, KARIYER_IN_SITE_APPLY_PATTERNS);
        if (!applyButton) {
          // In-site listing without an apply button: throwing keeps the tab
          // open in front and routes the opportunity to retryable 'failed'
          // with this message — never a terminal 'completed' for a listing
          // that was never submitted.
          keepOpen = true;
          await page.bringToFront();
          throw new Error('Başvuru butonu bulunamadı; ilan sekmede açık, manuel başvurabilirsiniz.');
        }
        await applyButton.click({ timeout: 5000 });
        await page.waitForTimeout(APPLY_SETTLE_TIMEOUT_MS).catch(() => undefined);

        const result = await runInSiteApplyFlow({
          page,
          modalSelector: await this.resolveApplyRoot(page),
          submitPatterns: KARIYER_SUBMIT_PATTERNS,
          nextPatterns: KARIYER_NEXT_PATTERNS,
          wallReason: 'Kariyer.net oturumu',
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
    await this.browserManager.runExclusive('Kariyer.net başvuru gönderme onayı', async () => {
      await runConfirmPendingSubmit({
        opportunityId,
        submitPatterns: KARIYER_SUBMIT_PATTERNS,
        nextPatterns: KARIYER_NEXT_PATTERNS,
        wallReason: 'Kariyer.net oturumu',
        browserManager: this.browserManager,
        pendingPages: this.pendingPages,
      });
    });
  }

  private async tryFillSearchForm(page: Page, keywords: string, location: string): Promise<void> {
    try {
      const positionInput = page.locator('input[placeholder*="Pozisyon"]').first();
      if ((await positionInput.count()) === 0) return;
      await positionInput.fill(keywords, { timeout: 5000 });

      const cityInput = page.locator('input[placeholder*="Şehir"]').first();
      if ((await cityInput.count()) > 0) {
        await cityInput.fill(location, { timeout: 5000 });
      }

      const searchButton = await findButtonByText(page, [/^ara$/i, /iş ara/i, /^search$/i]);
      if (searchButton) {
        await searchButton.click({ timeout: 5000 });
      } else {
        await positionInput.press('Enter', { timeout: 5000 });
      }
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
    } catch {
      // Best effort — the keyword-slug URL fallback still runs.
    }
  }

  private async resolveApplyRoot(page: Page): Promise<string> {
    for (const selector of KARIYER_MODAL_SELECTORS.split(',').map((part) => part.trim())) {
      if ((await page.locator(selector).count().catch(() => 0)) > 0) return selector;
    }
    return 'body';
  }

  private async enrichWithDetailPage(context: BrowserContext, job: DiscoveredJob): Promise<void> {
    const page = await context.newPage();
    try {
      const loaded = await tryGotoWithWallGuard(
        page,
        job.sourceUrl,
        this.browserManager,
        'Kariyer.net oturumu',
        DETAIL_LOAD_TIMEOUT_MS,
      );
      if (!loaded) return;
      const detail = await page
        .evaluate((args: { descriptionSelector: string; externalMarkerPattern: string }) => {
          const bodyText = document.body?.innerText ?? '';
          const descriptionElement =
            document.querySelector(args.descriptionSelector) ?? document.querySelector('main') ?? document.body;
          return {
            description: (descriptionElement?.textContent ?? '').replace(/\s+/g, ' ').trim(),
            inSiteApply: /hemen başvur|başvuru yap/i.test(bodyText),
            externalApply: new RegExp(args.externalMarkerPattern, 'i').test(bodyText),
          };
        }, {
          descriptionSelector: KARIYER_DETAIL_DESCRIPTION_SELECTOR,
          externalMarkerPattern: KARIYER_EXTERNAL_MARKER_PATTERN.source,
        })
        .catch(() => null);
      if (!detail) return;
      if (detail.description) job.rawDescription = detail.description.slice(0, RAW_DESCRIPTION_MAX_LENGTH);
      if (detail.inSiteApply) job.applyMode = 'easy_apply';
      else if (detail.externalApply) job.applyMode = 'external';
    } finally {
      await page.close().catch(() => undefined);
    }
  }
}
