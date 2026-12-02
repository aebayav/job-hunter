import type { Page } from 'playwright';
import type { BrowserManager } from '../browserManager.js';
import { tryGotoWithWallGuard } from './adapterShared.js';

/**
 * A company found in a technopark directory. `url` is the company's own
 * website when the directory exposes it directly; when the directory only
 * links to its own per-company profile page, `detailUrl` holds that page and
 * the website/e-mail are read from it during the crawl.
 */
export type DirectoryCompanyLink = {
  name: string;
  url: string;
  contextText: string;
  detailUrl?: string;
  /** Contact addresses the directory itself publishes for the company. */
  knownEmails?: string[];
};

const DIRECTORY_PAGE_TIMEOUT_MS = 20_000;

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
};

const hostMatches = (url: string, domain: string): boolean => {
  const host = hostOf(url);
  return host === domain || host.endsWith(`.${domain}`);
};

/**
 * ODTÜ Teknokent renders its firm list client-side from a static JSON file
 * (`/assets/data/companies.json`, `[{ name, url }]`), so the DOM holds only
 * internal `detail.php?id=N` links. Reading the JSON gives every company's
 * own website in one request.
 */
export async function readOdtuCompanies(page: Page): Promise<DirectoryCompanyLink[]> {
  const rows = await page.evaluate(async () => {
    const response = await fetch('/assets/data/companies.json', { credentials: 'same-origin' });
    if (!response.ok) return [];
    const data: unknown = await response.json();
    return Array.isArray(data) ? (data as { name?: unknown; url?: unknown }[]) : [];
  });
  return normalizeOdtuRows(rows);
}

export function normalizeOdtuRows(rows: { name?: unknown; url?: unknown }[]): DirectoryCompanyLink[] {
  const seen = new Set<string>();
  const companies: DirectoryCompanyLink[] = [];
  for (const row of rows) {
    const name = typeof row.name === 'string' ? row.name.replace(/\s+/g, ' ').trim() : '';
    let rawUrl = typeof row.url === 'string' ? row.url.trim() : '';
    if (!name || !rawUrl) continue;
    if (!/^https?:\/\//i.test(rawUrl)) rawUrl = `http://${rawUrl.replace(/^\/+/, '')}`;
    const host = hostOf(rawUrl);
    if (!host || seen.has(host)) continue;
    seen.add(host);
    companies.push({ name, url: rawUrl, contextText: name });
  }
  return companies;
}

/**
 * Hacettepe Teknokent lists firms per sector (`/tr/firma_rehberi/<sektör>-N`)
 * and each firm has a profile page (`/tr/firma/<slug>-N`) with its website,
 * e-mail and description as plain text. The sector name is kept as context so
 * the keyword filter can use it.
 */
export async function readHacettepeCompanies(
  page: Page,
  directoryUrl: string,
  browserManager: BrowserManager,
): Promise<DirectoryCompanyLink[]> {
  const sectorLinks = await page.evaluate(() => {
    const found = new Map<string, string>();
    for (const anchor of Array.from(document.querySelectorAll('a[href*="/firma_rehberi/"]'))) {
      const href = (anchor as HTMLAnchorElement).href.split('#')[0];
      if (!found.has(href)) found.set(href, (anchor.textContent ?? '').replace(/\s+/g, ' ').trim());
    }
    return [...found.entries()].map(([url, label]) => ({ url, label }));
  });

  const companies = new Map<string, DirectoryCompanyLink>();
  for (const sector of sectorLinks) {
    const loaded = await tryGotoWithWallGuard(
      page,
      sector.url,
      browserManager,
      'Teknokent rehberi (Hacettepe sektör sayfası)',
      DIRECTORY_PAGE_TIMEOUT_MS,
    );
    if (!loaded) continue;
    const sectorLabel = sector.label || decodeURIComponent(sector.url.split('/').pop() ?? '').replace(/[-_]\d*$/, '').replace(/_/g, ' ');
    const firms = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a[href*="/firma/"]')).map((anchor) => ({
        url: (anchor as HTMLAnchorElement).href.split('#')[0],
        name: (anchor.textContent ?? '').replace(/\s+/g, ' ').trim(),
      })),
    );
    for (const firm of firms) {
      if (!firm.name || !hostMatches(firm.url, hostOf(directoryUrl))) continue;
      const existing = companies.get(firm.url);
      if (existing) {
        if (!existing.contextText.includes(sectorLabel)) existing.contextText += ` ${sectorLabel}`;
        continue;
      }
      companies.set(firm.url, { name: firm.name, url: '', detailUrl: firm.url, contextText: sectorLabel });
    }
  }
  return [...companies.values()];
}

const TEKNOPARK_ANKARA_API = 'https://app-tweb.teknoparkankara.com.tr/public/firma-istatistikleri';

type TeknoparkAnkaraFirm = { Unvan?: unknown; Websitesi?: unknown; FirmaEmail?: unknown; AnaSektorTanimi_Id?: unknown };
type TeknoparkAnkaraSector = { Id?: unknown; Adi?: unknown };

/**
 * Teknopark Ankara's site is a Nuxt SPA; its "Firmalar" page loads the firm
 * list from the site's own public API (the same requests the page makes):
 * `/firmalar` (Unvan, Websitesi, FirmaEmail, AnaSektorTanimi_Id) and
 * `/sektorler` (Id → Adi).
 */
export async function readTeknoparkAnkaraCompanies(page: Page): Promise<DirectoryCompanyLink[]> {
  // evaluate gövdesinde adlandırılmış iç fonksiyon yok: tsx/esbuild bunlara
  // tarayıcıda tanımsız olan `__name` yardımcısını ekler.
  const payload = await page.evaluate(async (apiBase: string) => {
    const responses = await Promise.all(
      ['firmalar', 'sektorler'].map((path) =>
        fetch(`${apiBase}/${path}?lang=tr`)
          .then((response) => (response.ok ? response.json() : {}))
          .catch(() => ({})),
      ),
    );
    const [firms, sectors] = responses.map((body: { data?: unknown }) => (Array.isArray(body.data) ? body.data : []));
    return { firms, sectors };
  }, TEKNOPARK_ANKARA_API);
  return normalizeTeknoparkAnkaraRows(
    payload.firms as TeknoparkAnkaraFirm[],
    payload.sectors as TeknoparkAnkaraSector[],
  );
}

export function normalizeTeknoparkAnkaraRows(
  firms: TeknoparkAnkaraFirm[],
  sectors: TeknoparkAnkaraSector[],
): DirectoryCompanyLink[] {
  const sectorNames = new Map<string, string>();
  for (const sector of sectors) {
    if (typeof sector.Adi === 'string') sectorNames.set(String(sector.Id), sector.Adi.trim());
  }
  const seen = new Set<string>();
  const companies: DirectoryCompanyLink[] = [];
  for (const firm of firms) {
    const name = typeof firm.Unvan === 'string' ? firm.Unvan.replace(/\s+/g, ' ').trim() : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    let url = typeof firm.Websitesi === 'string' ? firm.Websitesi.trim() : '';
    if (url && !/^https?:\/\//i.test(url)) url = `http://${url.replace(/^\/+/, '')}`;
    if (url && !hostOf(url)) url = '';
    const email = typeof firm.FirmaEmail === 'string' ? firm.FirmaEmail.trim() : '';
    companies.push({
      name,
      url,
      contextText: sectorNames.get(String(firm.AnaSektorTanimi_Id)) ?? '',
      knownEmails: email ? [email] : [],
    });
  }
  return companies;
}

/** Picks the dedicated reader for a known directory; null means "use the generic link reader". */
export function pickDirectoryReader(
  directoryUrl: string,
): ((page: Page, directoryUrl: string, browserManager: BrowserManager) => Promise<DirectoryCompanyLink[]>) | null {
  if (hostMatches(directoryUrl, 'odtuteknokent.com.tr')) return (page) => readOdtuCompanies(page);
  if (hostMatches(directoryUrl, 'hacettepeteknokent.com.tr')) return readHacettepeCompanies;
  if (hostMatches(directoryUrl, 'teknoparkankara.com.tr')) return (page) => readTeknoparkAnkaraCompanies(page);
  return null;
}

/**
 * Reads website, e-mail text and description from a directory's own firm
 * profile page (Hacettepe style: values are plain text, not links). Links and
 * addresses on the directory's own domain (footer, teknokent contact) are
 * ignored.
 */
export function parseFirmProfileText(
  bodyText: string,
  directoryHost: string,
  companyName: string,
): { websiteUrl: string | null; description: string } {
  const text = bodyText.replace(/\s+/g, ' ');
  const nameIndex = companyName ? text.indexOf(companyName) : -1;
  const focus = nameIndex >= 0 ? text.slice(nameIndex) : text;

  let websiteUrl: string | null = null;
  for (const match of focus.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"']+/gi)) {
    // Rehberdeki yazım hataları da düzeltilir: "http://https//s4e.io" → "https://s4e.io".
    const candidate = match[0].replace(/[),.;]+$/, '').replace(/^https?:\/\/(https?)(?::\/*|\/\/)/i, '$1://');
    const url = /^https?:\/\//i.test(candidate) ? candidate : `http://${candidate}`;
    const host = hostOf(url);
    if (!host || host === directoryHost || host.endsWith(`.${directoryHost}`)) continue;
    websiteUrl = url;
    break;
  }
  return { websiteUrl, description: focus.slice(0, 1500) };
}
