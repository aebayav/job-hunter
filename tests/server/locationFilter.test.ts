import { describe, it, expect } from 'vitest';
import {
  detectProvince,
  filterJobsByLocation,
  splitKeywordQueries,
} from '../../src/server/orchestrator/locationFilter.js';
import type { DiscoveredJob } from '../../src/shared/types.js';

const job = (city: string, rawDescription: string, id = 1): DiscoveredJob => ({
  title: 'İlan',
  company: 'Firma',
  city,
  sourceUrl: `https://www.linkedin.com/jobs/view/${id}`,
  applyMode: 'external',
  rawDescription,
});

describe('detectProvince', () => {
  it('finds provinces in glued LinkedIn card text and ASCII spellings', () => {
    // Gerçek tarama #39 metni: kart metni kelimeleri yapıştırıyor.
    expect(detectProvince('ElpaFixJunior Full Stack DeveloperIstanbul, Istanbul, Türkiye · 18 hours ago')).toBe('İstanbul');
    expect(detectProvince('Çankaya, Ankara, Türkiye')).toBe('Ankara');
    expect(detectProvince('Izmir, Türkiye (Hybrid)')).toBe('İzmir');
  });

  it('does not match short province names inside other words', () => {
    expect(detectProvince('Advanced Vanilla JS and coordinator role')).toBeNull();
    expect(detectProvince('Junior Full Stack Developer')).toBeNull();
  });
});

describe('splitKeywordQueries', () => {
  it('splits comma/semicolon/newline lists into unique trimmed queries', () => {
    expect(splitKeywordQueries('Junior DevOps Engineer, Sistem Mühendisi;\nSRE , Sistem Mühendisi')).toEqual([
      'Junior DevOps Engineer',
      'Sistem Mühendisi',
      'SRE',
    ]);
  });
});

describe('filterJobsByLocation', () => {
  it('drops Istanbul jobs for an Ankara search and fixes garbage city fields', () => {
    const { kept, droppedCount } = filterJobsByLocation(
      [
        job('Junior Full Stack Developer', 'ElpaFixJunior Full Stack DeveloperIstanbul, Istanbul, Türkiye · 18 hours ago', 1),
        job('Sistem Mühendisi', 'ITB BİLGİ TEKNOLOJİLERİSistem Mühendisi Ankara, Türkiye · 2 hours ago', 2),
        job('', 'Junior DevOps Istanbul, Türkiye (Remote) · Uzaktan', 3),
        job('', 'Konumu belirtilmemiş bir ilan', 4),
      ],
      'ankara',
    );
    expect(droppedCount).toBe(1);
    expect(kept.map((item) => [item.sourceUrl.slice(-1), item.city])).toEqual([
      ['2', 'Ankara'],
      ['3', 'İstanbul'],
      ['4', 'Ankara'],
    ]);
  });

  it('does not filter when the requested location is not a province', () => {
    const jobs = [job('İstanbul', 'x')];
    expect(filterJobsByLocation(jobs, 'Türkiye')).toEqual({ kept: jobs, droppedCount: 0 });
  });
});
