import type { BrowserContext, Page } from 'playwright';
import type { BrowserManager } from '../browserManager.js';
import { normalizeJobUrl } from '../../db/database.js';
import type { DiscoveredCompanyEmail } from '../../../shared/types.js';
import { tryGotoWithWallGuard } from './adapterShared.js';
import {
  parseFirmProfileText,
  pickDirectoryReader,
  type DirectoryCompanyLink,
} from './teknokentDirectoryReaders.js';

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
 * passes; otherwise at least one keyword (or a related field term, see
 * `expandKeywords`) must start a word in the company text (name, directory
 * context, profile description and homepage text).
 *
 * Both sides are folded so the Turkish dotless/dotted-i distinction never
 * breaks a match: "YAZILIM", "yazılım" and "yazilim" all compare equal
 * (uppercase ASCII "I" lowercases to "i" while Turkish text carries "ı", and
 * "İ" lowercases to "i" plus a combining dot — both are normalized away).
 * Only the start of a word is anchored, so Turkish suffixes still match
 * ("yazılım" matches "Yazılımları").
 */
const TURKISH_TO_ASCII: Record<string, string> = { ı: 'i', ç: 'c', ğ: 'g', ö: 'o', ş: 's', ü: 'u' };
const foldForLocalFilter = (text: string): string =>
  text
    .toLowerCase()
    .replace(/̇/g, '')
    .replace(/[ıçğöşü]/g, (letter) => TURKISH_TO_ASCII[letter] ?? letter);

/** Seniority/level words say nothing about what a company does. */
const SENIORITY_WORDS = new Set(['junior', 'jr', 'senior', 'sr', 'mid', 'intern', 'stajyer', 'staj', 'entry', 'level', 'yeni', 'mezun']);

/**
 * Job-title keywords ("Junior DevOps", "Full-Stack") almost never appear in a
 * firm directory or on a company homepage; companies describe their field
 * instead ("yazılım", "bulut"). Each known role keyword is expanded to the
 * field terms a matching company would use. Fine-grained CV fit is judged
 * later by the Gemini evaluator.
 */
const SOFTWARE_TERMS = ['yazilim', 'software', 'bilisim', 'bilgi teknolojileri'];
const FULL_STACK_TERMS = ['full-stack', 'full stack', 'fullstack', 'frontend', 'front-end', 'backend', 'back-end', 'react', 'web uygulama', 'web tabanli', ...SOFTWARE_TERMS];
const BACKEND_TERMS = ['backend', 'back-end', 'java', '.net', 'node.js', 'python', 'mikroservis', 'microservice', ...SOFTWARE_TERMS];
const FRONTEND_TERMS = ['frontend', 'front-end', 'react', 'angular', 'vue', 'web uygulama', 'web tabanli', ...SOFTWARE_TERMS];
const MOBILE_TERMS = ['mobil', 'mobile', 'android', 'ios', 'flutter', ...SOFTWARE_TERMS];
const KEYWORD_EXPANSIONS: Record<string, string[]> = {
  devops: ['devops', 'dev ops', 'cloud', 'bulut', 'kubernetes', 'docker', 'ci/cd', 'sre', 'altyapi', 'infrastructure', ...SOFTWARE_TERMS],
  'full-stack': FULL_STACK_TERMS,
  'full stack': FULL_STACK_TERMS,
  fullstack: FULL_STACK_TERMS,
  backend: BACKEND_TERMS,
  'back-end': BACKEND_TERMS,
  frontend: FRONTEND_TERMS,
  'front-end': FRONTEND_TERMS,
  mobile: MOBILE_TERMS,
  mobil: MOBILE_TERMS,
  software: SOFTWARE_TERMS,
  yazilim: SOFTWARE_TERMS,
  developer: SOFTWARE_TERMS,
  gelistirici: SOFTWARE_TERMS,
};

export function expandKeywords(keywords: string[]): string[] {
  const terms = new Set<string>();
  for (const keyword of keywords) {
    const folded = foldForLocalFilter(keyword).replace(/\s+/g, ' ').trim();
    const meaningful = folded
      .split(' ')
      .filter((word) => word.length > 0 && !SENIORITY_WORDS.has(word))
      .join(' ');
    if (!meaningful) continue;
    terms.add(meaningful);
    for (const part of [meaningful, ...meaningful.split(' ')]) {
      for (const related of KEYWORD_EXPANSIONS[part] ?? []) terms.add(related);
    }
  }
  return [...terms];
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function passesLocalPreFilter(text: string, keywords: string[]): boolean {
  const terms = expandKeywords(keywords);
  if (terms.length === 0) return true;
  const haystack = foldForLocalFilter(text);
  return terms.some((term) => new RegExp(`(^|[^a-z0-9])${escapeRegExp(term)}`).test(haystack));
}

const SOCIAL_MEDIA_HOST_PATTERN =
  /(facebook|twitter|x\.com|instagram|linkedin|youtube|tiktok|pinterest|medium|t\.me|telegram|whatsapp|wa\.me|threads|behance|dribbble|github|gitlab|bitbucket|spotify|soundcloud)/i;
const NON_PAGE_ASSET_PATTERN = /\.(png|jpe?g|gif|svg|webp|css|js|pdf|zip|rar|7z|docx?|xlsx?|pptx?|mp3|mp4|webm)(?:$|\?)/i;
const CONTACT_PAGE_PATTERN = /iletisim|contact|kariyer|career|insan-kaynaklari|hakkimizda/i;

const DIRECTORY_PAGE_TIMEOUT_MS = 20_000;
const COMPANY_PAGE_TIMEOUT_MS = 12_000;
const MAX_CONTACT_LINK_CANDIDATES = 8;
const MAX_CONTACT_PAGES_PER_COMPANY = 3;
const RAW_DESCRIPTION_MAX_LENGTH = 4000;
const FILTER_TEXT_MAX_LENGTH = 20_000;
const COMPANY_CRAWL_CONCURRENCY = 4;

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
};

/**
 * Collects external company links from a technopark firm-rehberi page,
 * excluding social media, the technopark's own domain (and its subdomains),
 * non-page assets and non-http(s) schemes. One link per external host.
 * Generic fallback for directories without a dedicated reader.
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
    },
    {
      directoryUrl,
      socialMediaSource: SOCIAL_MEDIA_HOST_PATTERN.source,
      nonPageAssetSource: NON_PAGE_ASSET_PATTERN.source,
    },
  );
}

/** Registrable-ish base of a host: "www.ik.firma.com.tr" → "firma.com.tr", "beevision.ai" → "beevision.ai". */
function baseDomain(host: string): string {
  const labels = host.toLowerCase().replace(/^www\./, '').split('.').filter(Boolean);
  const secondLevel = new Set(['com', 'net', 'org', 'gov', 'edu', 'gen', 'web', 'bel', 'k12', 'co', 'ac']);
  const keep = labels.length >= 3 && secondLevel.has(labels[labels.length - 2]) ? 3 : 2;
  return labels.slice(-keep).join('.');
}

/**
 * Company sites often list customers' or partners' addresses (references,
 * distributors). When at least one address is on the company's own domain,
 * only those are kept so the HR mail never goes to a third party.
 */
export function preferCompanyDomainEmails(emails: ClassifiedEmail[], websiteUrl: string): ClassifiedEmail[] {
  const siteBase = baseDomain(hostOf(websiteUrl));
  if (!siteBase) return emails;
  const own = emails.filter((item) => baseDomain(item.email.slice(item.email.lastIndexOf('@') + 1)) === siteBase);
  return own.length > 0 ? own : emails;
}

/** Adds the page's e-mails to `emails` and returns its visible text (for the keyword filter). */
async function collectPageEmails(
  page: Page,
  emails: Map<string, ClassifiedEmail>,
  ignoredEmailHost?: string,
): Promise<string> {
  const snapshot = await page
    .evaluate(() => {
      const bodyClone = document.body ? (document.body.cloneNode(true) as HTMLElement) : null;
      bodyClone?.querySelectorAll('script, style, noscript, svg, iframe').forEach((element) => element.remove());
      // Metin düğümleri boşlukla birleştirilir: textContent komşu öğeleri
      // yapıştırır ("info@firma.com" + "Web" → "info@firma.comweb").
      const parts: string[] = [];
      if (bodyClone) {
        const walker = document.createTreeWalker(bodyClone, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const value = node.nodeValue?.trim();
          if (value) parts.push(value);
        }
      }
      const pageText = parts.join(' ').slice(0, 100000);
      const mailtoHrefs = Array.from(document.querySelectorAll('a[href^="mailto:" i]'))
        .map((anchor) => anchor.getAttribute('href') ?? '')
        .filter(Boolean);
      return { pageText, mailtoHrefs };
    })
    .catch(() => null);
  if (!snapshot) return '';
  for (const found of extractAndClassifyEmails(snapshot.pageText, snapshot.mailtoHrefs)) {
    const host = found.email.slice(found.email.lastIndexOf('@') + 1);
    if (ignoredEmailHost && (host === ignoredEmailHost || host.endsWith(`.${ignoredEmailHost}`))) continue;
    if (!emails.has(found.email)) emails.set(found.email, found);
  }
  return snapshot.pageText.replace(/\s+/g, ' ');
}

/**
 * Visits a technopark firm-rehberi page and lists its companies — with a
 * dedicated reader for directories whose firm list is not plain external
 * links (ODTÜ: JSON data file, Hacettepe: sector + firm profile pages), and
 * the generic external-link reader otherwise. Each company's profile page
 * (if any) and homepage are read; the keyword filter runs on that combined
 * text, and only matching companies get up to 3 internal contact/career
 * pages crawled (12s timeout per page) to collect and classify e-mail
 * addresses. Every navigation is login/CAPTCHA-wall guarded: the run pauses
 * for the user instead of ever attempting a bypass. Companies that yield no
 * real e-mail are skipped.
 */
export class TeknokentScraper {
  constructor(private readonly browserManager: BrowserManager) {}

  async scrapeDirectoryAndWebsites(params: {
    directoryUrls: { name: string; city: string; url: string }[];
    keywords: string[];
    maxCompanies?: number;
    onCompanyFound: (item: DiscoveredCompanyEmail) => Promise<void>;
    onProgress?: (message: string) => void;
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
          if (!loaded) {
            throw new Error('Rehber sayfası açılamadı (site erişimi engelliyor veya yanıt vermiyor).');
          }

          const pageTitle = await page.title().catch(() => '');
          if (/requested has been blocked|web page blocked|access denied|erişim engellendi/i.test(pageTitle)) {
            // Güvenlik duvarı otomatik tarayıcıyı bilerek engelliyor: aşmaya çalışılmaz.
            throw new Error(
              'Site güvenlik duvarı otomatik tarayıcı erişimini engelliyor; bu rehber taranamıyor. Firmaları özel teknokent olarak elle ekleyebilirsiniz.',
            );
          }

          const reader = pickDirectoryReader(directory.url);
          const companies = reader
            ? await reader(page, directory.url, this.browserManager)
            : await extractDirectoryCompanyLinks(page, directory.url);
          if (companies.length === 0) {
            throw new Error('Rehberde firma listesi bulunamadı (sayfa yapısı tanınmadı).');
          }

          // Firmalar birkaç sekmede paralel incelenir: tek sekmeyle ~400 firmalık
          // bir rehber firma başına ~8 sn ile saatler sürüyordu. Bulunan her
          // firma anında kaydedilir (sonuçlar tarama bitmeden görünür).
          let nextIndex = 0;
          let checked = 0;
          const worker = async (): Promise<void> => {
            while (nextIndex < companies.length && foundCount < maxCompanies) {
              const company = companies[nextIndex++];
              const item = await this.crawlCompanyWebsite(context, directory, company, params.keywords);
              checked += 1;
              params.onProgress?.(
                `${directory.name}: ${checked}/${companies.length} firma incelendi, ${foundCount} uygun bulundu`,
              );
              if (!item || foundCount >= maxCompanies) continue;
              foundCount += 1;
              await params.onCompanyFound(item);
            }
          };
          await Promise.all(Array.from({ length: COMPANY_CRAWL_CONCURRENCY }, () => worker()));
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
    keywords: string[],
  ): Promise<DiscoveredCompanyEmail | null> {
    const page = await context.newPage();
    const emails = new Map<string, ClassifiedEmail>();
    const directoryHost = hostOf(directory.url);
    try {
      let websiteSource = company.url;
      let profileDescription = '';
      for (const found of extractAndClassifyEmails((company.knownEmails ?? []).join(' '), [])) {
        emails.set(found.email, found);
      }

      if (company.detailUrl) {
        const profileLoaded = await tryGotoWithWallGuard(
          page,
          company.detailUrl,
          this.browserManager,
          `Firma profili (${company.name})`,
          COMPANY_PAGE_TIMEOUT_MS,
        );
        if (!profileLoaded) return null;
        const profileText = await collectPageEmails(page, emails, directoryHost);
        const profile = parseFirmProfileText(profileText, directoryHost, company.name);
        profileDescription = profile.description;
        websiteSource = profile.websiteUrl ?? '';
      }

      const nameAndContext = [company.name, company.contextText, profileDescription].join(' ');
      // Profil/rehber metni zaten eşleşiyorsa ana sayfa yalnızca e-posta için açılır.
      let filterText = nameAndContext;

      let websiteUrl = websiteSource ? normalizeJobUrl(websiteSource) : '';
      let meta = { title: '', metaDescription: '' };
      let websiteLoaded = false;
      if (websiteUrl) {
        websiteLoaded = await tryGotoWithWallGuard(
          page,
          websiteUrl,
          this.browserManager,
          `Firma sitesi (${company.name})`,
          COMPANY_PAGE_TIMEOUT_MS,
        );
        if (websiteLoaded) {
          const homepageText = await collectPageEmails(page, emails);
          filterText = `${filterText} ${homepageText.slice(0, FILTER_TEXT_MAX_LENGTH)}`;
          meta = await page
            .evaluate(() => ({
              title: document.title ?? '',
              metaDescription: document.querySelector('meta[name="description"]')?.getAttribute('content') ?? '',
            }))
            .catch(() => ({ title: '', metaDescription: '' }));
          filterText = `${filterText} ${meta.title} ${meta.metaDescription}`;
        }
      } else {
        websiteUrl = company.detailUrl ?? directory.url;
      }

      if (!passesLocalPreFilter(filterText, keywords)) return null;

      const rawDescription = [company.name, company.contextText, profileDescription, meta.title, meta.metaDescription]
        .filter((part) => part.trim().length > 0)
        .join(' — ')
        .slice(0, RAW_DESCRIPTION_MAX_LENGTH);

      if (websiteLoaded) {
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
      }

      if (emails.size === 0) return null;
      return {
        companyName: company.name,
        city: directory.city,
        websiteUrl,
        sourceDirectoryUrl: directory.url,
        rawDescription,
        emails: preferCompanyDomainEmails([...emails.values()], websiteUrl).sort(compareByEmailType),
      };
    } finally {
      await page.close().catch(() => undefined);
    }
  }
}
