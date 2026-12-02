import type { TechnoparkSeed } from '../../../shared/types.js';
import type { AppDatabase } from '../../db/database.js';

/**
 * Built-in Turkish technopark directory with each technopark's public
 * firm-rehberi (company directory) URL. Every URL below was verified live on
 * 2026-12-01 by fetching the page (HTTP 200 + expected page title), except
 * Teknopark İstanbul, whose site returns 403 to plain HTTP clients but whose
 * firm directory page is confirmed to exist at this address.
 */
export const SEEDED_TECHNOPARKS: TechnoparkSeed[] = [
  {
    id: 1,
    city: 'Ankara',
    name: 'ODTÜ Teknokent',
    directoryUrl: 'https://www.odtuteknokent.com.tr/tr/firmalar/tum-firmalar.php',
    isCustom: false,
  },
  {
    id: 2,
    city: 'Ankara',
    name: 'Bilkent Cyberpark',
    directoryUrl: 'https://www.cyberpark.com.tr/firma-arsiv',
    isCustom: false,
  },
  {
    id: 3,
    city: 'Ankara',
    name: 'Hacettepe Teknokent',
    directoryUrl: 'https://www.hacettepeteknokent.com.tr/tr/firma_rehberi',
    isCustom: false,
  },
  {
    id: 4,
    city: 'Ankara',
    name: 'Teknopark Ankara',
    directoryUrl: 'https://www.teknoparkankara.com.tr/firmalar',
    isCustom: false,
  },
  {
    id: 5,
    city: 'İstanbul',
    name: 'İTÜ ARI Teknokent',
    directoryUrl: 'https://www.ariteknokent.com.tr/tr/teknoloji-firmalari/teknokentli-firmalar',
    isCustom: false,
  },
  {
    id: 6,
    city: 'İstanbul',
    name: 'Yıldız Teknopark',
    directoryUrl: 'https://www.yildizteknopark.com.tr/firmalarimiz',
    isCustom: false,
  },
  {
    id: 7,
    city: 'İstanbul',
    name: 'Teknopark İstanbul',
    directoryUrl: 'https://www.teknoparkistanbul.com.tr/firmalar',
    isCustom: false,
  },
  {
    id: 8,
    city: 'İstanbul',
    name: 'Boğaziçi Teknopark',
    directoryUrl: 'https://bogaziciteknopark.com/firmalarimiz',
    isCustom: false,
  },
  {
    id: 9,
    city: 'İzmir',
    name: 'Ege Teknopark',
    directoryUrl: 'https://www.egeteknopark.com.tr/tr/firmalar',
    isCustom: false,
  },
  {
    id: 10,
    city: 'İzmir',
    name: 'İYTE Teknopark',
    directoryUrl: 'https://www.teknoparkizmir.com.tr/tr/firmalar',
    isCustom: false,
  },
  {
    id: 11,
    city: 'İzmir',
    name: 'DEPARK',
    directoryUrl: 'https://www.depark.com/firmalar/',
    isCustom: false,
  },
  {
    id: 12,
    city: 'Kocaeli',
    name: 'Bilişim Vadisi',
    directoryUrl: 'https://bilisimvadisi.com.tr/hakkimizda/firmalar/kocaeli/',
    isCustom: false,
  },
  {
    id: 13,
    city: 'Kocaeli',
    name: 'Kocaeli Üniversitesi Teknopark',
    directoryUrl: 'https://kouteknopark.com/firmalarimiz',
    isCustom: false,
  },
  {
    id: 14,
    city: 'Bursa',
    name: 'ULUTEK',
    directoryUrl: 'https://ulutekpartnerim.com/firmalar',
    isCustom: false,
  },
  {
    id: 15,
    city: 'Eskişehir',
    name: 'ATAP',
    directoryUrl: 'https://atap.com.tr/firmalar',
    isCustom: false,
  },
];

/**
 * Task 1 ships the `technoparks` table empty; the orchestrator calls this once
 * at startup so the built-in directory is available. Only inserts when the
 * table is completely empty, so user-added custom technoparks are never
 * overwritten on later boots.
 */
/** Built-in directory URLs that moved after they were seeded into existing databases. */
const RETIRED_DIRECTORY_URLS: { oldUrl: string; newUrl: string }[] = [
  // 2026-12-02: /firma-rehberi artık 404; firma listesi /firmalar sayfasında.
  { oldUrl: 'https://www.teknoparkankara.com.tr/firma-rehberi', newUrl: 'https://www.teknoparkankara.com.tr/firmalar' },
];

export function seedTechnoparksIfEmpty(db: AppDatabase): void {
  if (db.listTechnoparks().length > 0) {
    for (const { oldUrl, newUrl } of RETIRED_DIRECTORY_URLS) db.replaceBuiltInTechnoparkUrl(oldUrl, newUrl);
    return;
  }
  for (const technopark of SEEDED_TECHNOPARKS) {
    db.addCustomTechnopark({
      city: technopark.city,
      name: technopark.name,
      directoryUrl: technopark.directoryUrl,
      // Built-ins must not carry the "özel" (custom) badge; only
      // user-added directory URLs are custom.
      isCustom: false,
    });
  }
}
