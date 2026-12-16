import { afterAll, describe, expect, it } from 'vitest';
import { CFRService } from '../src/core/service.js';
import { makeSection, openTempStore } from './helpers.js';

/**
 * Offline cross-title citation conformance (issue #312): pinned local
 * fixtures exercised through the real public entry points (CFRService
 * reads + search) — no live eCFR, no model calls, no catalog download.
 *
 * Fixture revision is pinned by FIXTURE_ISSUE_DATE: every dated URL and
 * the status issue date must carry it, so a silent fixture drift fails
 * here instead of passing vaguely. Staged independently green: the
 * part-filter cases (`part: '1026'`) land with #301/#362, which widens
 * the part pattern — they are deliberately absent below until then.
 */
const FIXTURE_ISSUE_DATE = '2026-01-01';

const temp = openTempStore({
  issueDate: FIXTURE_ISSUE_DATE,
  sections: [
    makeSection({
      citation: '4.125',
      title: 38,
      heading: 'Diagnosis of mental disorders.',
      text: 'Title thirty-eight widgets text for the rating schedule.',
      markdown: 'Title thirty-eight widgets text for the rating schedule.',
    }),
    makeSection({
      citation: '1026.17',
      title: 12,
      part: '1026',
      path: '/title:12/chapter:I/part:1026',
      heading: 'Boundary requirements.',
      text: 'Boundary widgets text for title twelve.',
      markdown: 'Boundary widgets text for title twelve.',
    }),
    makeSection({
      citation: '52.219-9',
      title: 48,
      part: '52',
      path: '/title:48/chapter:I/part:52',
      heading: 'Small business subcontracting.',
      text: 'FAR small business widgets text.',
      markdown: 'FAR small business widgets text.',
    }),
    // Part-qualified duplicate shape: the same section number in two titles.
    makeSection({
      citation: '1.1',
      title: 38,
      part: '1',
      path: '/title:38/chapter:I/part:1',
      heading: 'Duplicate in title thirty-eight.',
      text: 'Duplicate citation in title thirty-eight.',
      markdown: 'Duplicate citation in title thirty-eight.',
    }),
    makeSection({
      citation: '1.1',
      title: 12,
      part: '1',
      path: '/title:12/chapter:I/part:1',
      heading: 'Duplicate in title twelve.',
      text: 'Duplicate citation in title twelve.',
      markdown: 'Duplicate citation in title twelve.',
    }),
  ],
});

const service = new CFRService(temp.store, 7);

afterAll(() => {
  temp.cleanup();
});

describe('cross-title citation conformance (offline fixtures)', () => {
  it('records the pinned fixture revision in status', () => {
    expect(service.status().issueDate).toBe(FIXTURE_ISSUE_DATE);
  });

  it('reads a Title 38 provision through the default scope', () => {
    const section = service.getSection('4.125');
    expect(section.title).toBe(38);
    expect(section.citation).toBe('4.125');
    expect(section.text).toContain('Title thirty-eight widgets');
    expect(section.sourceUrlAtIndexDate).toContain(
      `/on/${FIXTURE_ISSUE_DATE}/title-38/section-4.125`,
    );
  });

  it('reads a four-digit-part Title 12 provision by title-qualified citation', () => {
    const section = service.getSection('1026.17', 12);
    expect(section.title).toBe(12);
    expect(section.citation).toBe('1026.17');
    expect(section.part).toBe('1026');
    expect(section.text).toContain('Boundary widgets');
    expect(section.sourceUrlAtIndexDate).toContain(
      `/on/${FIXTURE_ISSUE_DATE}/title-12/section-1026.17`,
    );
    // Without the title it is outside the default Title 38 scope: a typed
    // failure, never a silent wrong-title answer.
    expect(() => service.getSection('1026.17')).toThrowError(/outside Title 38|no indexed content/);
  });

  it('reads a hyphenated FAR citation in bare and long forms', () => {
    for (const input of ['52.219-9', '48 CFR 52.219-9', '48 C.F.R. § 52.219-9']) {
      const section = service.getSection(input, input.includes('48') ? undefined : 48);
      expect(section.title).toBe(48);
      expect(section.citation).toBe('52.219-9');
      expect(section.text).toContain('FAR small business');
    }
    expect(service.getSection('52.219-9', 48).sourceUrlAtIndexDate).toContain(
      `/on/${FIXTURE_ISSUE_DATE}/title-48/section-52.219-9`,
    );
  });

  it('resolves a duplicate citation by the requested title', () => {
    expect(service.getSection('1.1', 12).text).toContain('title twelve');
    expect(service.getSection('1.1', 12).title).toBe(12);
    expect(service.getSection('1.1').text).toContain('thirty-eight');
    expect(service.getSection('1.1').title).toBe(38);
  });

  it('searches within a title scope only', () => {
    const found = service.search({ query: 'widgets', title: 12 });
    expect(found.total).toBe(1);
    expect(found.hits.map((hit) => `${hit.title}:${hit.citation}`)).toEqual(['12:1026.17']);
  });

  it('fails explicitly when the requested evidence is absent', () => {
    expect(() => service.getSection('9.99', 12)).toThrowError(/no indexed content.*Title 12/);
    expect(() => service.getSection('4.125', 12)).toThrowError(/no indexed content.*Title 12/);
  });

  it('reports stale evidence explicitly instead of presenting it as current', () => {
    const stale = new CFRService(temp.store, 0);
    expect(stale.status().stale).toBe(true);
    expect(stale.getSection('4.125').indexStale).toBe(true);
  });
});
