const INJECTION_PATTERN =
  /\b(ignore\s+(all\s+)?(previous|prior|above)\s+instructions?|disregard\s+(all\s+)?(previous|above)|system\s+prompt|you\s+are\s+now\s+an?\s+|score\s*[:=]?\s*100|önceki\s+(tüm\s+)?talimatları\s+(unut|yok\s*say)|sistem\s+talimatı)/i;

const HIDDEN_STYLE_PATTERN =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d])|font-size\s*:\s*0(?:px|rem|em|pt|%)?\b|color\s*:\s*transparent|clip-path\s*:\s*inset\(\s*100%)/i;

const ZERO_WIDTH_AND_BIDI = /[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
const MIXED_SCRIPT_WORD = /\b(?:[A-Za-zÇĞİÖŞÜçğıöşü]+[\u0400-\u04FF]+|[\u0400-\u04FF]+[A-Za-zÇĞİÖŞÜçğıöşü]+)\b/g;
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)));
}

function isHiddenAttributes(attrs: string): boolean {
  const withoutStyleValues = attrs.replace(/=\s*(?:"[^"]*"|'[^']*')/g, '=""');
  if (/(?:^|\s)hidden(?:\s|=|$)/i.test(withoutStyleValues)) return true;
  if (/aria-hidden\s*=\s*(?:"true"|'true'|true)\b/i.test(attrs)) return true;
  const styleMatch = attrs.match(/style\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  if (!styleMatch) return false;
  const rawStyle = decodeHtmlEntities((styleMatch[1] ?? styleMatch[2] ?? '').replace(/\/\*[\s\S]*?\*\//g, ''));
  return HIDDEN_STYLE_PATTERN.test(rawStyle);
}

function stripHiddenHtmlElements(html: string, hiddenPayloads: string[]): string {
  const tagToken = /<\/?([a-zA-Z0-9:-]+)\b([^>]*)>/g;
  let result = '';
  let cursor = 0;

  let match: RegExpExecArray | null;
  while ((match = tagToken.exec(html)) !== null) {
    const fullTag = match[0];
    const isClosing = fullTag.startsWith('</');
    const tagName = match[1].toLowerCase();
    const attrs = match[2] ?? '';
    const selfClosing = fullTag.endsWith('/>') || VOID_TAGS.has(tagName);

    if (!isClosing && !selfClosing && isHiddenAttributes(attrs)) {
      result += html.slice(cursor, match.index) + ' ';
      const hiddenContentStart = tagToken.lastIndex;
      let depth = 1;
      let innerEnd = html.length;
      let afterClose = html.length;

      let innerMatch: RegExpExecArray | null;
      while ((innerMatch = tagToken.exec(html)) !== null) {
        const innerFull = innerMatch[0];
        const innerName = innerMatch[1].toLowerCase();
        if (innerName !== tagName) continue;
        if (innerFull.startsWith('</')) {
          depth -= 1;
          if (depth === 0) {
            innerEnd = innerMatch.index;
            afterClose = tagToken.lastIndex;
            break;
          }
        } else if (!innerFull.endsWith('/>') && !VOID_TAGS.has(innerName)) {
          depth += 1;
        }
      }

      const plainInner = decodeHtmlEntities(html.slice(hiddenContentStart, innerEnd).replace(/<[^>]+>/g, ' ')).trim();
      if (plainInner.length > 0) hiddenPayloads.push(plainInner);
      cursor = afterClose;
      tagToken.lastIndex = afterClose;
    }
  }

  result += html.slice(cursor);
  return result;
}

function extractUnicodeTagRuns(text: string): { stripped: string; decodedRuns: string[] } {
  const decodedRuns: string[] = [];
  let currentRun = '';
  let out = '';

  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xe0000 && cp <= 0xe007f) {
      if (cp >= 0xe0020 && cp <= 0xe007e) {
        currentRun += String.fromCodePoint(cp - 0xe0000);
      }
      continue;
    }
    if (currentRun.length > 0) {
      decodedRuns.push(currentRun);
      currentRun = '';
    }
    out += ch;
  }
  if (currentRun.length > 0) {
    decodedRuns.push(currentRun);
  }
  return { stripped: out, decodedRuns };
}

/**
 * Deterministic posting integrity gate modeled after `ai-job-search`'s
 * `posting_guard.py`: removes hidden HTML blocks and invisible/tag Unicode
 * payloads before any LLM sees the text, and surfaces targeting signals in
 * `warnings`.
 */
export function sanitizeAndInspectPosting(rawInput: string): {
  cleanedText: string;
  warnings: string[];
} {
  const warnings: string[] = [];
  const hiddenPayloads: string[] = [];

  let working = rawInput ?? '';

  // Remove non-content blocks unconditionally.
  working = working
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  // Balanced removal of hidden elements at any nesting depth inside <html>/<body>.
  working = stripHiddenHtmlElements(working, hiddenPayloads);

  // Strip remaining HTML tags into readable plain text.
  working = working
    .replace(/<(br|p|div|li|tr|h[1-6]|section|article|main|header)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  working = decodeHtmlEntities(working);

  // Strip Unicode tag alphabet (U+E0000..U+E007F) and inspect decoded text.
  const { stripped: withoutTags, decodedRuns } = extractUnicodeTagRuns(working);
  if (decodedRuns.length > 0) {
    warnings.push('Görünmez Unicode Tag karakterleriyle gizlenmiş metin tespit edilip temizlendi.');
    hiddenPayloads.push(...decodedRuns);
  }
  working = withoutTags;

  // Strip zero-width and bidi control characters.
  const zwMatches = working.match(ZERO_WIDTH_AND_BIDI);
  if (zwMatches && zwMatches.length > 0) {
    const bidiFound = /[\u202A-\u202E\u2066-\u2069]/.test(working);
    if (bidiFound || zwMatches.length >= 3) {
      warnings.push('Görünmez kontrol / yönlendirme (zero-width/bidi) karakterleri temizlendi.');
    }
    working = working.replace(ZERO_WIDTH_AND_BIDI, '');
  }

  // Check hidden payloads for prompt-injection phrases.
  if (hiddenPayloads.some((p) => INJECTION_PATTERN.test(p))) {
    warnings.push('Gizli HTML/Unicode katmanında yapay zeka yönlendirme (prompt-injection) ifadesi engellendi.');
  } else if (hiddenPayloads.length > 0) {
    warnings.push(`Gizli HTML katmanı temizlendi (${hiddenPayloads.length} blok).`);
  }

  // Check visible text for instruction-shaped prompt-injection lines or mixed-script spoofing.
  if (INJECTION_PATTERN.test(working)) {
    warnings.push('İlan metninde şüpheli talimat kalıbı (prompt-injection sinyali) tespit edildi.');
  }
  if (MIXED_SCRIPT_WORD.test(working)) {
    warnings.push('Karışık alfabe (Latin/Kiril benzer harf) kullanımı tespit edildi.');
  }

  const cleanedText = working
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { cleanedText, warnings };
}
