import { describe, expect, it } from 'vitest';
import { ServiceError, UpstreamFormatError } from '../src/core/errors.js';
import { HttpError } from '../src/core/http-client.js';
import { fetchSectionRendererFallback, parseSectionRenderer } from '../src/core/renderer.js';
import type { EcfrApi } from '../src/core/ecfr.js';
import { createTestLogger } from './helpers.js';

function rendererHtml(
  options: {
    metadata?: string | null;
    heading?: string;
    body?: string;
    className?: string;
    close?: boolean;
  } = {},
): string {
  const metadata =
    options.metadata === undefined
      ? `data-hierarchy-metadata='{"citation":"48 CFR 52.204-21","path":"title:48/subtitle:A/chapter:1/subchapter:C/part:52/subpart:52.2/subject_group:g/section:52.204-21"}'`
      : options.metadata === null
        ? ''
        : `data-hierarchy-metadata='${options.metadata}'`;
  const heading = options.heading ?? '§ 52.204-21 Basic safeguarding.';
  const body =
    options.body ?? '<p>Alpha &amp; beta &#x2014; &#8212;; &#0; &unknown; &sect;</p><p>Second.</p>';
  return `<div class="top"></div><div class="${options.className ?? 'other section'}"><h4 ${metadata}>${heading}</h4>${body}</div>${options.close === false ? '' : '</div>'}`;
}

describe('parseSectionRenderer', () => {
  it('parses section structure, entities, links, lists, scripts and tables', () => {
    const html = rendererHtml({
      metadata: JSON.stringify({
        citation: '48 CFR 52.204-21',
        hierarchy: [
          { type: 'subtitle', identifier: 'A' },
          { level: 'chapter', number: '1' },
          { type: 'part', identifier: 52 },
          null,
          12,
          { type: 'bad' },
          'subchapter:C',
          'garbage',
        ],
      }),
      heading: '52.204-21 <em>Basic</em> safeguarding.',
      body: `
        <script>ignored()</script><style>p{}</style>
        <p>A &amp; B &AMP; &#x2014; &#8212; &#0; &#x110000; &unknown; &nbsp; &ndash; &quot;x&quot; &apos; &lt; &gt; &ldquo; &rdquo; &lsquo; &sect;;</p>
        <p>Link <a href="https://example.test/a">secure</a> and <a href="http://example.test/b">plain</a> and
        <a href="https://u:p@example.test/c">auth</a> and <a href="https://[bad">bad</a> and <a>none</a>.</p>
        <ul><li>One</li><li>Two</li></ul>
        <table><tr><th>Head | one</th><th>Head 2</th></tr><tr><td>Cell 1</td><td>Cell 2</td></tr>
        <tr><td>10<br>20</td><td><p>First</p><p>Second</p></td></tr></table>
        <h1>Heading</h1><blockquote>Quote</blockquote>
        <div><p>Nested <strong>bold</strong></p></div>
      `,
    });
    const section = parseSectionRenderer(html, '52.204-21', 48);
    expect(section.citation).toBe('52.204-21');
    expect(section.heading).toBe('Basic safeguarding.');
    expect(section.chapter).toBe('1');
    expect(section.subchapter).toBe('C');
    expect(section.part).toBe('52');
    expect(section.subpart).toBeNull();
    expect(section.subjectGroup).toBeNull();
    expect(section.path).toBe('/subtitle:A/chapter:1/part:52/subchapter:C');
    expect(section.text).toContain('A & B & — — &#0; &#x110000; &unknown;');
    expect(section.text).toContain('(https://example.test/a)');
    expect(section.text).not.toContain('http://example.test/b');
    expect(section.text).not.toContain('u:p@');
    expect(section.text).toContain('- One');
    expect(section.text).toContain('Head | one | Head 2');
    expect(section.text).not.toContain('ignored');
    expect(section.markdown).toContain('| Head \\| one | Head 2 |');
    // Cell boundaries survive as spaces instead of concatenating values.
    expect(section.text).toContain('10 20 | First Second');
    expect(section.markdown).toContain('| 10 20 | First Second |');
    expect(section.markdown).toContain('| --- | --- |');
  });

  it('accepts an object hierarchy, a bare citation prefix and an empty table', () => {
    const metadata = JSON.stringify({
      citation: '38 C.F.R. § 4.1',
      hierarchy: [{ type: 'part', id: '4' }],
    });
    const html = rendererHtml({
      metadata,
      heading: '4.1 Heading',
      body: '<table></table><p>Body</p>',
    });
    const section = parseSectionRenderer(html, '38 CFR 4.1', 38);
    expect(section.heading).toBe('Heading');
    expect(section.part).toBe('4');
    expect(section.text).toBe('Body');
  });

  it('keeps a heading with no citation prefix and handles attribute quote forms', () => {
    const html = rendererHtml({
      metadata: JSON.stringify({ citation: '48 CFR 52.204-21', path: 'part:52' }),
      heading: 'Plain heading',
      body: '<p data-a=one data-b="two">Text</p>',
    });
    expect(parseSectionRenderer(html, '52.204-21', 48).heading).toBe('Plain heading');
  });

  it.each([
    ['missing heading', '<div class="section"><p>No heading</p></div>', 'no h4 heading'],
    ['missing metadata', '<div class="section"><h4>§ 1.1 H</h4></div>', 'metadata is invalid'],
    ['array metadata', rendererHtml({ metadata: '[]' }), 'metadata is invalid'],
    ['non-section wrapper', '<div class="other"><p>x</p></div>', 'no complete section'],
    [
      'unclosed section',
      `<div class="section"><h4 data-hierarchy-metadata='{"citation":"48 CFR 52.204-21","path":"part:52"}'>§ 52.204-21 H</h4><p>Body</p>`,
      'no complete section',
    ],
    [
      'wrong citation',
      rendererHtml({ metadata: JSON.stringify({ citation: '48 CFR 52.204-22', path: 'part:52' }) }),
      'does not match',
    ],
    [
      'wrong title',
      rendererHtml({ metadata: JSON.stringify({ citation: '38 CFR 52.204-21', path: 'part:52' }) }),
      'does not match',
    ],
    [
      'non-string citation',
      rendererHtml({ metadata: JSON.stringify({ citation: 4, path: 'part:52' }) }),
      'does not match',
    ],
    ['invalid expected citation', rendererHtml(), 'does not match'],
    [
      'missing path',
      rendererHtml({ metadata: JSON.stringify({ citation: '48 CFR 52.204-21' }) }),
      'no path',
    ],
  ])('rejects %s', (_label, html, message) => {
    expect(() =>
      parseSectionRenderer(
        html,
        _label === 'invalid expected citation' ? 'not-a-citation' : '52.204-21',
        48,
      ),
    ).toThrow(UpstreamFormatError);
    expect(() =>
      parseSectionRenderer(
        html,
        _label === 'invalid expected citation' ? 'not-a-citation' : '52.204-21',
        48,
      ),
    ).toThrow(message);
  });

  it('rejects appendix renderer metadata', () => {
    const html = rendererHtml({
      metadata: JSON.stringify({
        citation: '48 CFR Appendix A to Part 52',
        path: 'part:52/appendix:A',
      }),
    });
    expect(() => parseSectionRenderer(html, '52.204-21', 48)).toThrow(/does not match/);
  });
});

describe('fetchSectionRendererFallback', () => {
  const error = new HttpError('HTTP 503 for /full', '/full', 503);

  it('falls back on a title-fetch failure and returns the rendered section', async () => {
    const ecfr = {
      getSectionRenderer: async (date: string, title: number, citation: string) => {
        expect([date, title, citation]).toEqual(['2026-01-01', 48, '52.204-21']);
        return rendererHtml();
      },
    } as unknown as EcfrApi;
    const section = await fetchSectionRendererFallback(ecfr, '2026-01-01', 48, '52.204-21', error);
    expect(section?.citation).toBe('52.204-21');
  });

  it('returns null for a renderer 404 and rethrows the original error otherwise', async () => {
    const missing = {
      getSectionRenderer: async () => {
        throw new HttpError('HTTP 404', '/renderer', 404);
      },
    } as unknown as EcfrApi;
    await expect(
      fetchSectionRendererFallback(missing, '2026-01-01', 48, '52.204-21', error),
    ).resolves.toBeNull();
    const failing = {
      getSectionRenderer: async () => {
        throw new HttpError('HTTP 502', '/renderer', 502);
      },
    } as unknown as EcfrApi;
    await expect(
      fetchSectionRendererFallback(failing, '2026-01-01', 48, '52.204-21', error),
    ).rejects.toBe(error);
    const malformed = {
      getSectionRenderer: async () => '<html></html>',
    } as unknown as EcfrApi;
    await expect(
      fetchSectionRendererFallback(malformed, '2026-01-01', 48, '52.204-21', error),
    ).rejects.toBe(error);
  });

  it('does not mask non-HTTP failures with the renderer', async () => {
    const ecfr = { getSectionRenderer: async () => rendererHtml() } as unknown as EcfrApi;
    const original = new Error('not HTTP');
    await expect(
      fetchSectionRendererFallback(ecfr, '2026-01-01', 48, '52.204-21', original),
    ).rejects.toBe(original);
  });
});

it('announces the fallback only when the renderer is really asked', async () => {
  const logger = createTestLogger();
  const announced = (): number =>
    logger.records.filter((record) => record.message === 'falling back to section renderer').length;
  let asked = 0;
  const ecfr = {
    getSectionRenderer: async () => {
      asked += 1;
      return rendererHtml();
    },
  } as unknown as EcfrApi;

  // A failure the renderer cannot recover from — a domain error, not an
  // HTTP one — is re-raised without a request. The log must not claim a
  // fallback that did not happen.
  const domainError = new ServiceError('eCFR serves no revision for that date', 'invalid_input');
  await expect(
    fetchSectionRendererFallback(ecfr, '2026-01-01', 48, '52.204-21', domainError, logger),
  ).rejects.toBe(domainError);
  expect(asked).toBe(0);
  expect(announced()).toBe(0);

  // And when the renderer IS asked, the log says so.
  const httpError = new HttpError('HTTP 503 for /full', '/full', 503);
  const section = await fetchSectionRendererFallback(
    ecfr,
    '2026-01-01',
    48,
    '52.204-21',
    httpError,
    logger,
  );
  expect(section?.citation).toBe('52.204-21');
  expect(asked).toBe(1);
  expect(announced()).toBe(1);
});
