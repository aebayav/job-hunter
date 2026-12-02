import type { BrowserContext, Page } from 'playwright';
import type { BrowserManager } from '../browserManager.js';
import { normalizeJobUrl } from '../../db/database.js';
import type { DiscoveredCompanyEmail } from '../../../shared/types.js';
import { tryGotoWithWallGuard } from './adapterShared.js';

export type ClassifiedEmail = { email: string; emailType: 'hr' | 'general' };

const EMAIL_PATTERN = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const ASSET_ENDINGS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.css', '.js'];
const BLOCKED_EMAIL_HOSTS = ['sentry.io', 'wixpress.com', 'example.com'];
const HR_LOCAL_PART_PATTERN =
  /^(ik|hr|kariyer|career|careers|jobs|talent|insankaynaklari|isealim|people|personel)\b/i;

const compareByEmailType = (a: ClassifiedEmail, b: ClassifiedEmail): number =>
  a.emailType === b.emailType ? 0 : a.emailType === 'hr' ? -1 : 1;

function isValidEmailCandidate(email: string): boolean {
  if (ASSET_ENDINGS.some((ending) => email.endsWith(ending))) return false;
  const atIndex = email.lastIndexOf('@');
  if (atIndex === -1) return false;
  const host = email.slice(atIndex + 1);
  return !BLOCKED_EMAIL_HOSTS.some((blocked) => host.includes(blocked));
}

/**
 * Extracts real email addresses from page text plus explicit `mailto:` hrefs.
 * Asset paths masquerading as emails (`banner@2x.png`, `logo@3x.webp`) and
 * tracking hosts (`...@o1234.ingest.sentry.io`, `...@wixpress.com`,
 * `...@example.com`) are rejected; `mailto:` prefixes and query strings
 * (`mailto:ik@firma.com?subject=CV`) are sanitized away. HR addresses
 * (`ik@`, `hr@`, `kariyer@`, `jobs@`, ...) are classified and sorted first.
 */
export function extractAndClassifyEmails(htmlOrText: string, mailtoHrefs: string[]): ClassifiedEmail[] {
  const seen = new Set<string>();
  const collected: ClassifiedEmail[] = [];

  const addCandidate = (raw: string): void => {
    const email = raw.trim().toLowerCase();
    if (!isValidEmailCandidate(email)) return;
    if (seen.has(email)) return;
    seen.add(email);
    collected.push({
      email,
      emailType: HR_LOCAL_PART_PATTERN.test(email.slice(0, email.indexOf('@'))) ? 'hr' : 'general',
    });
  };

  for (const href of mailtoHrefs) {
    const cleaned = href.trim().replace(/^mailto:/i, '').replace(/\?.*$/, '');
    for (const match of cleaned.matchAll(EMAIL_PATTERN)) addCandidate(match[0]);
  }
  for (const match of htmlOrText.matchAll(EMAIL_PATTERN)) addCandidate(match[0]);

  return collected.sort(compareByEmailType);
}

/**
 * Cheap pre-Gemini keyword filter. With no keywords provided, every company
 * passes; otherwise at least one keyword must appear in the directory row text
 * (company name + sector/description snippet).
 *
 * Both sides are folded so the Turkish dotless/dotted-i distinction never
 * breaks a match: "YAZILIM", "yazılım" and "yazilim" all compare equal
 * (uppercase ASCII "I" lowercases to "i" while Turkish text carries "ı", and
 * "İ" lowercases to "i" plus a combining dot — both are normalized away).
 */
const foldForLocalFilter = (text: string): string => text.toLowerCase().replace(/ı/g, 'i').replace(/\u0307/g, '');

export function passesLocalPreFilter(text: string, keywords: string[]): boolean {
  const normalized = keywords
    .map((keyword) => foldForLocalFilter(keyword).trim())
    .filter((keyword) => keyword.length > 0);
  if (normalized.length === 0) return true;
  const haystack = foldForLocalFilter(text);
  return normalized.some((keyword) => haystack.includes(keyword));
}

type DirectoryCompanyLink = { name: string; url: string; contextText: string };

const SOCIAL_MEDIA_HOST_PATTERN =
  /(facebook|twitter|x\.com|instagram|linkedin|youtube|tiktok|pinterest|medium|t\.me|telegram|whatsapp|wa\.me|threads|behance|dribbble|github|gitlab|bitbucket|spotify|soundcloud)/i;
const NON_PAGE_ASSET_PATTERN = /\.(png|jpe?g|gif|svg|webp|css|js|pdf|zip|rar|7z|docx?|xlsx?|pptx?|mp3|mp4|webm)(?:$|\?)/i;
const CONTACT_PAGE_PATTERN = /iletisim|contact|kariyer|career|insan-kaynaklari|hakkimizda/i;

const DIRECTORY_PAGE_TIMEOUT_MS = 20_000;
const COMPANY_PAGE_TIMEOUT_MS = 12_000;
const MAX_CONTACT_LINK_CANDIDATES = 8;
const MAX_CONTACT_PAGES_PER_COMPANY = 3;
const RAW_DESCRIPTION_MAX_LENGTH = 4000;

/**
 * Collects external company links from a technopark firm-rehberi page,
 * excluding social media, the technopark's own domain (and its subdomains),
 * non-page assets and non-http(s) schemes. One link per external host.
 */
export async function extractDirectoryCompanyLinks(
  page: Page,
  directoryUrl: string,
): Promise<DirectoryCompanyLink[]> {
  return page.evaluate(
    (args: { directoryUrl: string; socialMediaSource: string; nonPageAssetSource: string }) => {
      let directoryHost = '';
      try {
        directoryHost = new URL(args.directoryUrl).hostname.replace(/^www\./i, '').toLowerCase();
      } catch {
        return [];
      }

      // Tarayıcı bağlamında Node tarafı sabitleri görünmez: desenler argüman
      // olarak .source metniyle taşınır ve burada RegExp'e dönüştürülür.
      const socialMediaPattern = new RegExp(args.socialMediaSource, 'i');
      const nonPageAssetPattern = new RegExp(args.nonPageAssetSource, 'i');

      const companies: { name: string; url: string; contextText: string }[] = [];
      const seenHosts = new Set<string>();
      for (const anchor of Array.from(document.querySelectorAll('a[href]'))) {
        const rawHref = anchor.getAttribute('href') ?? '';
        if (/^(mailto:|tel:|javascript:)/i.test(rawHref)) continue;
        let linkUrl: URL;
        try {
          linkUrl = new URL(rawHref, window.location.href);
        } catch {
          continue;
        }
        if (linkUrl.protocol !== 'http:' && linkUrl.protocol !== 'https:') continue;
        const host = linkUrl.hostname.replace(/^www\./i, '').toLowerCase();
        if (!host || host === directoryHost || host.endsWith(`.${directoryHost}`) || directoryHost.endsWith(`.${host}`)) {
          continue;
        }
        if (socialMediaPattern.test(host)) continue;
        if (nonPageAssetPattern.test(linkUrl.pathname)) continue;
      if (seenHosts.has(host)) continue;
      seenHosts.add(host);

      const anchorText = (anchor.textContent ?? '').replace(/\s+/g, ' ').trim();
      const looksLikeUrl = /^(https?:\/\/|www\.)/i.test(anchorText);
      const container = anchor.closest('div, li, tr, article, td');
      const contextText = (container?.textContent ?? anchor.textContent ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 600);
      companies.push({
        name: anchorText && !looksLikeUrl ? anchorText : host,
        url: linkUrl.toString(),
        contextText,
      });
    }
    return companies;
  }, {
    directoryUrl,
    socialMediaSource: SOCIAL_MEDIA_HOST_PATTERN.source,
    nonPageAssetSource: NON_PAGE_ASSET_PATTERN.source,
  });
}

async function collectPageEmails(page: Page, emails: Map<string, ClassifiedEmail>): Promise<void> {
  const snapshot = await page
    .evaluate(() => {
      const bodyClone = document.body ? (document.body.cloneNode(true) as HTMLElement) : null;
      bodyClone?.querySelectorAll('script, style, noscript, svg, iframe').forEach((element) => element.remove());
      const pageText = (bodyClone?.textContent ?? '').slice(0, 100000);
      const mailtoHrefs = Array.from(document.querySelectorAll('a[href^="mailto:" i]'))
        .map((anchor) => anchor.getAttribute('href') ?? '')
        .filter(Boolean);
      return { pageText, mailtoHrefs };
    })
    .catch(() => null);
  if (!snapshot) return;
  for (const found of extractAndClassifyEmails(snapshot.pageText, snapshot.mailtoHrefs)) {
    if (!emails.has(found.email)) emails.set(found.email, found);
  }
}

/**
 * Visits a technopark firm-rehberi page, extracts external company website
 * links, applies the cheap local keyword pre-filter, then crawls each
 * company's homepage plus up to 3 internal contact/career pages (12s timeout
 * per page) to collect and classify email addresses. Every navigation is
 * login/CAPTCHA-wall guarded: the run pauses for the user instead of ever
 * attempting a bypass. Companies that yield no real email are skipped.
 */
export class TeknokentScraper {
  constructor(private readonly browserManager: BrowserManager) {}

  async scrapeDirectoryAndWebsites(params: {
    directoryUrls: { name: string; city: string; url: string }[];
    keywords: string[];
    maxCompanies?: number;
    onCompanyFound: (item: DiscoveredCompanyEmail) => Promise<void>;
  }): Promise<void> {
    const maxCompanies = params.maxCompanies ?? Number.POSITIVE_INFINITY;
    let foundCount = 0;

    await this.browserManager.runExclusive('Teknokent firma taraması', async (context) => {
      for (const directory of params.directoryUrls) {
        if (foundCount >= maxCompanies) break;
        const page = await context.newPage();
        try {
          const loaded = await tryGotoWithWallGuard(
            page,
            directory.url,
            this.browserManager,
            `Teknokent rehberi (${directory.name})`,
            DIRECTORY_PAGE_TIMEOUT_MS,
          );
          if (!loaded) continue;

          const companies = await extractDirectoryCompanyLinks(page, directory.url);
          for (const company of companies) {
            if (foundCount >= maxCompanies) break;
            if (!passesLocalPreFilter(`${company.name} ${company.contextText}`, params.keywords)) continue;
            const item = await this.crawlCompanyWebsite(context, directory, company);
            if (!item) continue;
            foundCount += 1;
            await params.onCompanyFound(item);
          }
        } finally {
          await page.close().catch(() => undefined);
        }
      }
    });
  }

  private async crawlCompanyWebsite(
    context: BrowserContext,
    directory: { name: string; city: string; url: string },
    company: DirectoryCompanyLink,
  ): Promise<DiscoveredCompanyEmail | null> {
    const page = await context.newPage();
    const emails = new Map<string, ClassifiedEmail>();
    try {
      const websiteUrl = normalizeJobUrl(company.url);
      const loaded = await tryGotoWithWallGuard(
        page,
        websiteUrl,
        this.browserManager,
        `Firma sitesi (${company.name})`,
        COMPANY_PAGE_TIMEOUT_MS,
      );
      if (!loaded) return null;

      await collectPageEmails(page, emails);
      const meta = await page
        .evaluate(() => ({
          title: document.title ?? '',
          metaDescription: document.querySelector('meta[name="description"]')?.getAttribute('content') ?? '',
        }))
        .catch(() => ({ title: '', metaDescription: '' }));
      const rawDescription = [company.name, company.contextText, meta.title, meta.metaDescription]
        .filter((part) => part.trim().length > 0)
        .join(' — ')
        .slice(0, RAW_DESCRIPTION_MAX_LENGTH);

      const contactLinks = await page
        .evaluate(
          (args: { patternSource: string; maxCandidates: number }) => {
            const pattern = new RegExp(args.patternSource, 'i');
            const currentHost = window.location.hostname.replace(/^www\./i, '').toLowerCase();
            const found: string[] = [];
            for (const anchor of Array.from(document.querySelectorAll('a[href]'))) {
              const rawHref = anchor.getAttribute('href') ?? '';
              if (/^(mailto:|tel:|javascript:)/i.test(rawHref)) continue;
              let linkUrl: URL;
              try {
                linkUrl = new URL(rawHref, window.location.href);
              } catch {
                continue;
              }
              if (linkUrl.protocol !== 'http:' && linkUrl.protocol !== 'https:') continue;
              const host = linkUrl.hostname.replace(/^www\./i, '').toLowerCase();
              if (host !== currentHost && !host.endsWith(`.${currentHost}`) && !currentHost.endsWith(`.${host}`)) {
                continue;
              }
              const linkText = (anchor.textContent ?? '').replace(/\s+/g, ' ').trim();
              if (!pattern.test(linkUrl.pathname) && !pattern.test(linkText)) continue;
              const normalized = `${linkUrl.origin}${linkUrl.pathname}`;
              if (!found.includes(normalized)) found.push(normalized);
              if (found.length >= args.maxCandidates) break;
            }
            return found;
          },
          { patternSource: CONTACT_PAGE_PATTERN.source, maxCandidates: MAX_CONTACT_LINK_CANDIDATES },
        )
        .catch(() => [] as string[]);

      for (const contactLink of contactLinks.slice(0, MAX_CONTACT_PAGES_PER_COMPANY)) {
        const contactLoaded = await tryGotoWithWallGuard(
          page,
          contactLink,
          this.browserManager,
          `Firma iletişim sayfası (${company.name})`,
          COMPANY_PAGE_TIMEOUT_MS,
        );
        if (!contactLoaded) continue;
        await collectPageEmails(page, emails);
      }

      if (emails.size === 0) return null;
      return {
        companyName: company.name,
        city: directory.city,
        websiteUrl,
        sourceDirectoryUrl: directory.url,
        rawDescription,
        emails: [...emails.values()].sort(compareByEmailType),
      };
    } finally {
      await page.close().catch(() => undefined);
    }
  }
}
