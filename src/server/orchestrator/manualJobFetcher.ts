import { createHash } from 'node:crypto';
import { normalizeJobUrl } from '../db/database.js';
import { sanitizeAndInspectPosting } from '../security/postingGuard.js';

export class ManualPostingInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManualPostingInputError';
  }
}

const PRIVATE_HOST_PATTERN =
  /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[::1\])$/i;

function validatePublicHttpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ManualPostingInputError('Geçerli bir http/https ilan URL adresi girin.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ManualPostingInputError('Yalnızca http veya https protokolündeki ilan bağlantıları desteklenir.');
  }
  if (PRIVATE_HOST_PATTERN.test(parsed.hostname)) {
    throw new ManualPostingInputError('Yerel ağ adresleri ilan kaynağı olarak kullanılamaz.');
  }
  return normalizeJobUrl(parsed.toString());
}

function parseTitleAndCompanyFromHeader(
  headerLine: string,
  fallbackUrl?: string,
): { title: string; company: string } {
  const cleaned = headerLine.replace(/\s+/g, ' ').trim();
  const separators = [' — ', ' - ', ' | ', ' @ ', ' · '];
  for (const sep of separators) {
    if (cleaned.includes(sep)) {
      const [left, right] = cleaned.split(sep).map((s) => s.trim()).filter(Boolean);
      if (left && right) {
        return { title: left.slice(0, 120), company: right.slice(0, 100) };
      }
    }
  }
  const hostFallback = fallbackUrl
    ? (() => {
        try {
          return new URL(fallbackUrl).hostname.replace(/^www\./i, '');
        } catch {
          return 'Manuel İlan';
        }
      })()
    : 'Manuel İlan';

  return {
    title: cleaned.slice(0, 120) || 'Manuel İş İlanı',
    company: hostFallback,
  };
}

export async function ingestManualPosting(
  input: {
    url?: string;
    rawText?: string;
    title?: string;
    company?: string;
    city?: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{
  title: string;
  company: string;
  city: string | null;
  sourceUrl: string;
  cleanedText: string;
  guardWarnings: string[];
}> {
  const rawUrl = input.url?.trim() ?? '';
  const rawText = input.rawText?.trim() ?? '';

  if (!rawUrl && !rawText) {
    throw new ManualPostingInputError('Değerlendirme için bir ilan URL adresi veya ilan metni girin.');
  }

  let canonicalUrl = '';
  let htmlTitle = '';
  let contentToSanitize = rawText;

  if (rawUrl) {
    canonicalUrl = validatePublicHttpUrl(rawUrl);
    if (!contentToSanitize) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        const res = await fetchFn(canonicalUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml',
          },
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new ManualPostingInputError(
            `İlan sayfası okunamadı (HTTP ${res.status}). Lütfen ilan metnini doğrudan yapıştırın.`,
          );
        }
        const html = await res.text();
        const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        htmlTitle = (titleMatch?.[1] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        contentToSanitize = html;
      } catch (err) {
        if (err instanceof ManualPostingInputError) throw err;
        throw new ManualPostingInputError(
          'İlan bağlantısına erişilemedi; lütfen ilan metnini doğrudan yapıştırarak deneyin.',
        );
      } finally {
        clearTimeout(timer);
      }
    }
  }

  const { cleanedText, warnings } = sanitizeAndInspectPosting(contentToSanitize);
  if (cleanedText.length < 15) {
    throw new ManualPostingInputError('İlan içeriği çok kısa veya boş; lütfen tam ilan metnini yapıştırın.');
  }

  const firstLine = htmlTitle || cleanedText.split('\n').find((l) => l.trim().length > 0) || '';
  const derived = parseTitleAndCompanyFromHeader(firstLine, canonicalUrl || undefined);

  const sourceUrl =
    canonicalUrl ||
    `manual:${createHash('sha256').update(cleanedText).digest('hex').slice(0, 16)}`;

  return {
    title: input.title?.trim() || derived.title,
    company: input.company?.trim() || derived.company,
    city: input.city?.trim() || null,
    sourceUrl,
    cleanedText: cleanedText.slice(0, 8000),
    guardWarnings: warnings,
  };
}
