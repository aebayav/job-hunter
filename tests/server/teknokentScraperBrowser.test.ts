// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { extractDirectoryCompanyLinks } from '../../src/server/browser/adapters/teknokentScraper.js';

/**
 * Regresyon testi: tarayıcı, `page.evaluate`'e verilen fonksiyonu closure'suz
 * (yalnızca kaynak metniyle) çalıştırır. Bu mock, aynı semantiği `fn.toString()
 * + eval` ile üretir: Node tarafındaki sabitlere evaluate gövdesinden erişmeye
 * çalışan kod gerçek tarayıcıda ReferenceError alırdı (bkz. scan_runs #17:
 * "SOCIAL_MEDIA_HOST_PATTERN is not defined").
 */
function browserLikePage() {
  return {
    evaluate: vi.fn(async (fn: unknown, ...args: unknown[]) => {
      const source = (fn as () => unknown).toString();
      const stripped = eval(`(${source})`) as (...callArgs: unknown[]) => unknown;
      return stripped(...args);
    }),
  };
}

describe('extractDirectoryCompanyLinks (browser-semantics evaluate)', () => {
  it('runs closure-stripped in the browser context and filters social/asset/own-domain links', async () => {
    document.body.innerHTML = `
      <div class="firm-row">
        <a href="https://www.ornek-yazilim.com.tr/tr/kariyer">Örnek Yazılım A.Ş.</a>
        <span>Savunma ve simülasyon yazılımları geliştirir.</span>
      </div>
      <a href="https://facebook.com/teknokentrehber">Facebook Sayfası</a>
      <a href="https://rehber.teknokent.org.tr/firma-detay/5">Rehberin kendi detay sayfası</a>
      <a href="https://cdn.rehber.org.tr/firma-logo.png">firma logosu</a>
      <a href="mailto:bilgi@rehber.teknokent.org.tr">Bilgi</a>
      <a href="https://www.ornek-yazilim.com.tr/iletisim">Örnek Yazılım (aynı host, tek kayıt)</a>
    `;

    const links = await extractDirectoryCompanyLinks(
      browserLikePage() as never,
      'https://rehber.teknokent.org.tr/firmalar',
    );

    expect(links).toHaveLength(1);
    expect(links[0].name).toContain('Örnek Yazılım');
    expect(links[0].url).toBe('https://www.ornek-yazilim.com.tr/tr/kariyer');
    expect(links[0].contextText).toContain('Savunma');
  });

  it('does not leak Node-side constants into the evaluate body (Regression: SOCIAL_MEDIA_HOST_PATTERN ReferenceError)', async () => {
    document.body.innerHTML = `<a href="https://firma.io/">Firma</a>`;

    // Pre-fix: evaluate gövdesi closure'suz koştuğunda ReferenceError fırlardı.
    // Post-fix: desenler argüman olarak taşınır, gövde kendi kendine yeter.
    await expect(
      extractDirectoryCompanyLinks(browserLikePage() as never, 'https://rehber.teknokent.org.tr/firmalar'),
    ).resolves.toBeTruthy();
  });
});
