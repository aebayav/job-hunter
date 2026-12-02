import type { BrowserContext } from 'playwright';
import type { BrowserManager } from '../browserManager.js';
import { normalizeJobUrl } from '../../db/database.js';
import { sanitizeAndInspectPosting } from '../../security/postingGuard.js';
import type { AppSettings, CandidateProfile, CvRecord, DiscoveredJob, Opportunity } from '../../../shared/types.js';
import { delay, parseLocationText, tryGotoWithWallGuard } from './adapterShared.js';
import type { ApplyExecutionResult } from './adapterShared.js';

const YOUTHALL_BASE = 'https://www.youthall.com';
const SEARCH_TIMEOUT_MS = 25_000;
const DETAIL_TIMEOUT_MS = 18_000;
const DEFAULT_LIMIT = 15;

export interface ParsedYouthallCard {
  title: string;
  company: string;
  city: string;
  sourceUrl: string;
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractYouthallListingsFromHtml(
  html: string,
  baseUrl: string = YOUTHALL_BASE,
): ParsedYouthallCard[] {
  const results: ParsedYouthallCard[] = [];
  const seen = new Set<string>();
  const anchorRegex = /<a\b([^>]*href=["']([^"']*\/(?:tr\/|en\/)?jobs\/[^"'#?]+)["'][^>]*)>([\s\S]*?)<\/a>/gi;

  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    const rawHref = match[2].trim();
    // Skip root /tr/jobs or /jobs navigation links without a posting slug
    const slugParts = rawHref.replace(/^https?:\/\/[^/]+/i, '').split('/').filter(Boolean);
    const jobsIdx = slugParts.findIndex((p) => p.toLowerCase() === 'jobs');
    if (jobsIdx === -1 || slugParts.length <= jobsIdx + 1) continue;

    let resolvedUrl: string;
    try {
      resolvedUrl = normalizeJobUrl(new URL(rawHref, baseUrl).toString());
    } catch {
      continue;
    }
    if (seen.has(resolvedUrl)) continue;
    seen.add(resolvedUrl);

    const inner = match[3];
    const headingMatch = inner.match(/<h[1-5][^>]*>([\s\S]*?)<\/h[1-5]>/i);
    const companyMatch = inner.match(/class=["'][^"']*company[^"']*["'][^>]*>([\s\S]*?)<\/[a-z0-9]+>/i);
    const locationMatch = inner.match(/class=["'][^"']*(?:location|city)[^"']*["'][^>]*>([\s\S]*?)<\/[a-z0-9]+>/i);

    const fallbackSlug = slugParts[slugParts.length - 1].replace(/-\d+$/, '').replace(/-/g, ' ');
    const fallbackCompany = slugParts.length > jobsIdx + 2 ? slugParts[jobsIdx + 1].replace(/-/g, ' ') : 'Youthall İlanı';

    const title = stripTags(headingMatch?.[1] ?? '') || stripTags(inner) || fallbackSlug;
    const company = stripTags(companyMatch?.[1] ?? '') || fallbackCompany;
    const city = parseLocationText(stripTags(locationMatch?.[1] ?? ''), '');

    results.push({ title, company, city, sourceUrl: resolvedUrl });
  }

  return results;
}

export class YouthallAdapter {
  private readonly browserManager: BrowserManager;

  constructor(deps: { browserManager: BrowserManager }) {
    this.browserManager = deps.browserManager;
  }

  async searchJobs(params: { keywords: string; location: string; limit?: number }): Promise<DiscoveredJob[]> {
    const limit = Math.max(1, Math.min(params.limit ?? DEFAULT_LIMIT, 40));
    const searchQuery = [params.keywords.trim(), params.location.trim()].filter(Boolean).join(' ');
    const searchUrl = `${YOUTHALL_BASE}/tr/jobs/?search=${encodeURIComponent(searchQuery)}`;

    return this.browserManager.runExclusive('Youthall ilan taraması', async (ctx: BrowserContext) => {
      const page = await ctx.newPage();
      try {
        const ok = await tryGotoWithWallGuard(
          page,
          searchUrl,
          this.browserManager,
          'Youthall arama sayfası',
          SEARCH_TIMEOUT_MS,
        );
        if (!ok) return [];

        await delay(1200);
        const html = await page.content();
        const cards = extractYouthallListingsFromHtml(html, YOUTHALL_BASE).slice(0, limit);
        const jobs: DiscoveredJob[] = [];

        for (const card of cards) {
          const detailOk = await tryGotoWithWallGuard(
            page,
            card.sourceUrl,
            this.browserManager,
            'Youthall ilan detayı',
            DETAIL_TIMEOUT_MS,
          );
          if (!detailOk) continue;

          const bodyHtml = await page
            .evaluate(() => {
              const main =
                document.querySelector('main, article, [class*="job-detail"], [class*="description"]') ??
                document.body;
              return main?.innerHTML ?? '';
            })
            .catch(() => '');

          const { cleanedText, warnings } = sanitizeAndInspectPosting(bodyHtml);
          if (cleanedText.length < 30) continue;

          jobs.push({
            title: card.title,
            company: card.company,
            city: card.city || params.location,
            sourceUrl: card.sourceUrl,
            applyMode: 'external',
            rawDescription: cleanedText.slice(0, 5000),
            // The orchestrator re-runs PostingGuard on the already-cleaned text,
            // which cannot see the hidden blocks removed here — carry them out.
            guardWarnings: warnings,
          });
          await delay(450);
        }

        return jobs;
      } finally {
        await page.close().catch(() => undefined);
      }
    });
  }

  async applyToJob(params: {
    opportunity: Opportunity;
    cv: CvRecord;
    profile: CandidateProfile;
    settings: AppSettings;
  }): Promise<ApplyExecutionResult> {
    await this.browserManager.openUrlInTab(params.opportunity.sourceUrl);
    return {
      outcome: 'opened_external',
      message: 'Youthall ilanı görünür Playwright sekmesinde açıldı; üretilen CV ve ön yazı hazır.',
    };
  }

  async confirmPendingSubmit(_opportunityId: number): Promise<void> {
    // Youthall listings are external-apply only.
  }
}
