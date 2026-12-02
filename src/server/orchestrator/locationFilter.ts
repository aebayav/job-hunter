import type { DiscoveredJob } from '../../shared/types.js';

/** Türkiye's 81 provinces, written as they appear capitalized in listings. */
const TURKISH_PROVINCES = [
  'Adana', 'Adıyaman', 'Afyonkarahisar', 'Ağrı', 'Aksaray', 'Amasya', 'Ankara', 'Antalya', 'Ardahan', 'Artvin',
  'Aydın', 'Balıkesir', 'Bartın', 'Batman', 'Bayburt', 'Bilecik', 'Bingöl', 'Bitlis', 'Bolu', 'Burdur', 'Bursa',
  'Çanakkale', 'Çankırı', 'Çorum', 'Denizli', 'Diyarbakır', 'Düzce', 'Edirne', 'Elazığ', 'Erzincan', 'Erzurum',
  'Eskişehir', 'Gaziantep', 'Giresun', 'Gümüşhane', 'Hakkari', 'Hatay', 'Iğdır', 'Isparta', 'İstanbul', 'İzmir',
  'Kahramanmaraş', 'Karabük', 'Karaman', 'Kars', 'Kastamonu', 'Kayseri', 'Kilis', 'Kırıkkale', 'Kırklareli',
  'Kırşehir', 'Kocaeli', 'Konya', 'Kütahya', 'Malatya', 'Manisa', 'Mardin', 'Mersin', 'Muğla', 'Muş', 'Nevşehir',
  'Niğde', 'Ordu', 'Osmaniye', 'Rize', 'Sakarya', 'Samsun', 'Şanlıurfa', 'Siirt', 'Sinop', 'Sivas', 'Şırnak',
  'Tekirdağ', 'Tokat', 'Trabzon', 'Tunceli', 'Uşak', 'Van', 'Yalova', 'Yozgat', 'Zonguldak',
];

/** ASCII spelling used by English-language listings ("Istanbul", "Izmir", "Eskisehir"). */
const toAscii = (text: string): string =>
  text
    .replace(/İ/g, 'I')
    .replace(/ı/g, 'i')
    .replace(/[Çç]/g, (c) => (c === 'Ç' ? 'C' : 'c'))
    .replace(/[Ğğ]/g, (c) => (c === 'Ğ' ? 'G' : 'g'))
    .replace(/[Öö]/g, (c) => (c === 'Ö' ? 'O' : 'o'))
    .replace(/[Şş]/g, (c) => (c === 'Ş' ? 'S' : 's'))
    .replace(/[Üü]/g, (c) => (c === 'Ü' ? 'U' : 'u'));

const LETTER = 'A-Za-zÇĞİÖŞÜçğıöşü';

/**
 * One matcher per province, case-sensitive on the capitalized name with a
 * non-letter after it. No left boundary: scraped card text glues words
 * together ("Junior DeveloperIstanbul, Türkiye"). Requiring the capital
 * letter keeps short names ("Van", "Ordu") from matching inside other words.
 */
const PROVINCE_MATCHERS = TURKISH_PROVINCES.map((name) => {
  const spellings = [...new Set([name, toAscii(name)])].map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return { name, pattern: new RegExp(`(?:${spellings.join('|')})(?![${LETTER}])`) };
});

const REMOTE_PATTERN = /\b(remote|uzaktan|tamamen uzaktan|home office|evden çalışma)\b/i;

/** Location lines sit at the top of a listing; later text often names other offices. */
const LOCATION_HEAD_LENGTH = 300;

/** First province named in the text (earliest position wins), or null. */
export function detectProvince(text: string): string | null {
  let best: { name: string; index: number } | null = null;
  for (const { name, pattern } of PROVINCE_MATCHERS) {
    const match = pattern.exec(text);
    if (match && (!best || match.index < best.index)) best = { name, index: match.index };
  }
  return best?.name ?? null;
}

/** "Junior DevOps, Cloud Engineer; SRE" → three separate searches. */
export function splitKeywordQueries(keywords: string): string[] {
  const parts = keywords
    .split(/[,;\n]/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter((part) => part.length > 0);
  return [...new Set(parts)];
}

/**
 * Keeps only jobs in the requested province. The province is read from the
 * adapter's city field first, then from the top of the listing text; the job's
 * `city` is rewritten to the detected province. Remote listings and listings
 * with no recognizable province are kept. When the requested location is not
 * a Turkish province (e.g. "Türkiye"), nothing is filtered.
 */
export function filterJobsByLocation(
  jobs: DiscoveredJob[],
  requestedLocation: string,
): { kept: DiscoveredJob[]; droppedCount: number } {
  const requested = detectProvince(requestedLocation) ?? detectProvince(capitalizeWords(requestedLocation));
  if (!requested) return { kept: jobs, droppedCount: 0 };

  const kept: DiscoveredJob[] = [];
  let droppedCount = 0;
  for (const job of jobs) {
    const head = job.rawDescription.slice(0, LOCATION_HEAD_LENGTH);
    const detected = detectProvince(job.city) ?? detectProvince(head);
    if (detected && detected !== requested && !REMOTE_PATTERN.test(`${job.city} ${head}`)) {
      droppedCount += 1;
      continue;
    }
    kept.push({ ...job, city: detected ?? requested });
  }
  return { kept, droppedCount };
}

/** "ankara" / "ANKARA" → "Ankara" so a lower-case form entry still resolves. */
function capitalizeWords(text: string): string {
  return text
    .toLocaleLowerCase('tr-TR')
    .replace(/(^|\s)(\S)/g, (_, space: string, first: string) => space + first.toLocaleUpperCase('tr-TR'));
}
