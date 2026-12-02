import { describe, it, expect } from 'vitest';
import {
  normalizeOdtuRows,
  normalizeTeknoparkAnkaraRows,
  parseFirmProfileText,
  pickDirectoryReader,
} from '../../src/server/browser/adapters/teknokentDirectoryReaders.js';
import {
  expandKeywords,
  passesLocalPreFilter,
  preferCompanyDomainEmails,
} from '../../src/server/browser/adapters/teknokentScraper.js';

describe('preferCompanyDomainEmails', () => {
  it("keeps only the company's own-domain addresses when there are any", () => {
    const emails = [
      { email: 'sales@awmltd.com', emailType: 'general' as const },
      { email: 'ik@beevision.ai', emailType: 'hr' as const },
      { email: 'info@mail.beevision.ai', emailType: 'general' as const },
    ];
    expect(preferCompanyDomainEmails(emails, 'http://www.beevision.ai').map((e) => e.email)).toEqual([
      'ik@beevision.ai',
      'info@mail.beevision.ai',
    ]);
    expect(preferCompanyDomainEmails([{ email: 'x@gmail.com', emailType: 'general' }], 'http://firma.com.tr')).toHaveLength(1);
  });
});

describe('teknokent directory readers', () => {
  it('picks dedicated readers for ODTÜ and Hacettepe, generic for others', () => {
    expect(pickDirectoryReader('https://www.odtuteknokent.com.tr/tr/firmalar/tum-firmalar.php')).not.toBeNull();
    expect(pickDirectoryReader('https://www.hacettepeteknokent.com.tr/tr/firma_rehberi')).not.toBeNull();
    expect(pickDirectoryReader('https://bogaziciteknopark.com/firmalarimiz')).toBeNull();
  });

  it('normalizes ODTÜ companies.json rows: adds scheme, drops empty and duplicate hosts', () => {
    const companies = normalizeOdtuRows([
      { name: '3Y TEKNOLOJİ YAZILIM', url: 'http://www.3yteknoloji.com.tr' },
      { name: 'Aynı Firma', url: 'https://3yteknoloji.com.tr/en' },
      { name: 'Şemasız', url: 'firma.com.tr' },
      { name: 'Boş URL', url: '' },
      { name: 42, url: 'http://x.com' },
    ]);
    expect(companies.map((company) => company.url)).toEqual(['http://www.3yteknoloji.com.tr', 'http://firma.com.tr']);
    expect(companies[0].contextText).toBe('3Y TEKNOLOJİ YAZILIM');
  });

  it('reads website and description from a Hacettepe firm profile, ignoring the directory domain', () => {
    const body = `Ana Sayfa Firma Rehberi İletişim www.hacettepeteknokent.com.tr Arksoft Bilişim Teknoloji A.Ş.
      (312) 502-21-21 http://www.arksoft.com.tr info@arksoft.com.tr Beytepe Ankara
      ARKSOFT BT yönetimi alanında yazılım çözümleri sunar.`;
    const profile = parseFirmProfileText(body, 'hacettepeteknokent.com.tr', 'Arksoft Bilişim Teknoloji A.Ş.');
    expect(profile.websiteUrl).toBe('http://www.arksoft.com.tr');
    expect(profile.description).toContain('yazılım çözümleri');
    expect(profile.description.startsWith('Arksoft')).toBe(true);
  });

  it('normalizes Teknopark Ankara API rows with sector names and published e-mails', () => {
    const companies = normalizeTeknoparkAnkaraRows(
      [
        { Unvan: 'Örnek Yazılım A.Ş.', Websitesi: 'www.ornek.com.tr', FirmaEmail: 'ik@ornek.com.tr', AnaSektorTanimi_Id: 24 },
        { Unvan: 'Sitesiz Ltd.', Websitesi: null, FirmaEmail: 'info@sitesiz.com', AnaSektorTanimi_Id: 1 },
        { Unvan: 'Örnek Yazılım A.Ş.', Websitesi: 'http://kopya.com' },
        { Unvan: '' },
      ],
      [
        { Id: 24, Adi: 'Yazılım' },
        { Id: 1, Adi: 'Diğer' },
      ],
    );
    expect(companies).toEqual([
      { name: 'Örnek Yazılım A.Ş.', url: 'http://www.ornek.com.tr', contextText: 'Yazılım', knownEmails: ['ik@ornek.com.tr'] },
      { name: 'Sitesiz Ltd.', url: '', contextText: 'Diğer', knownEmails: ['info@sitesiz.com'] },
    ]);
    expect(pickDirectoryReader('https://www.teknoparkankara.com.tr/firmalar')).not.toBeNull();
  });

  it('repairs doubled schemes from directory typos without touching hosts that start with "http"', () => {
    expect(parseFirmProfileText('Firma http://https//s4e.io', 'h.com.tr', 'Firma').websiteUrl).toBe('https://s4e.io');
    expect(parseFirmProfileText('Firma http://httpbin.org', 'h.com.tr', 'Firma').websiteUrl).toBe('http://httpbin.org');
  });
});

describe('keyword pre-filter expansion', () => {
  it('drops seniority words and expands role keywords to company field terms', () => {
    const terms = expandKeywords(['Junior DevOps', 'Full-Stack', 'Junior Software']);
    expect(terms).toContain('devops');
    expect(terms).toContain('bulut');
    expect(terms).toContain('yazilim');
    expect(terms).not.toContain('junior');
    expect(terms).not.toContain('junior devops');
  });

  it('matches software companies for role keywords that never appear in directory text', () => {
    const keywords = ['DevOps', 'Full-Stack', 'Junior Software'];
    expect(passesLocalPreFilter('ARKSOFT BİLİŞİM TEKNOLOJİ A.Ş.', keywords)).toBe(true);
    expect(passesLocalPreFilter('Atlas Eğitim Yazılımları Sanayi Ltd. Şti.', keywords)).toBe(true);
    expect(passesLocalPreFilter('Organik Tarım ve Gübre Teknolojileri', keywords)).toBe(false);
  });

  it('anchors terms at word starts so short terms do not match inside other words', () => {
    // "sre" must not match "süreç"/"pressure"; "ios" must not match "senaryos..."
    expect(passesLocalPreFilter('Pressure sensor manufacturing', ['devops'])).toBe(false);
    expect(passesLocalPreFilter('Kubernetes ve bulut altyapısı', ['devops'])).toBe(true);
  });
});
