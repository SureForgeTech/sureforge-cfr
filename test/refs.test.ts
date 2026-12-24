import { afterAll, describe, expect, it } from 'vitest';
import { main, parseArgs } from '../src/cli.js';
import { buildCitationGraph, formatRefsGraph } from '../src/commands/refs.js';
import { CFRService } from '../src/core/service.js';
import { makeSection, openTempStore } from './helpers.js';

const temp = openTempStore({
  issueDate: '2026-01-15',
  sections: [
    makeSection({
      title: 38,
      part: '3',
      citation: '3.303',
      heading: 'Principles relating to service connection.',
      text: 'Service connection principles. See § 4.130 and 28 CFR 16.3. (Authority: 38 U.S.C. 501)',
    }),
    makeSection({
      title: 38,
      part: '4',
      citation: '4.130',
      heading: 'Schedule of ratings—Mental disorders.',
      text: 'Mental disorders referencing § 3.303.',
    }),
  ],
});

const service = new CFRService(temp.store, 7);

afterAll(() => temp.cleanup());

describe('cfr-free refs CLI', () => {
  it('parses refs arguments and validates options', () => {
    expect(parseArgs(['refs', '38 CFR 3.303', '--json', '--demo'])).toEqual({
      command: 'refs',
      citation: '38 CFR 3.303',
      json: true,
      demo: true,
    });
    expect(parseArgs(['refs', '3.303', '--title=38'])).toEqual({
      command: 'refs',
      citation: '3.303',
      title: 38,
      json: false,
    });
    expect(() => parseArgs(['refs'])).toThrow(/requires a citation/);
    expect(() => parseArgs(['refs', '3.303', '--bad'])).toThrow(/unknown option/);
  });

  it('builds and formats outgoing, cross-title, incoming, and statutory authority links', () => {
    const graph = buildCitationGraph(service.getSection('3.303', 38));
    const formatted = formatRefsGraph(graph);
    expect(formatted).toContain('38 CFR § 3.303 — Principles relating to service connection.');
    expect(formatted).toContain('-> 38 CFR § 4.130');
    expect(formatted).toContain('-> 28 CFR § 16.3 (not in this copy — Title 28)');
    expect(formatted).toContain('<- 38 CFR § 4.130');
    expect(formatted).toContain('[section] 38 U.S.C. 501');

    const empty = formatRefsGraph({
      ...graph,
      kind: 'appendix',
      demo: true,
      outgoing: { sameTitle: [], crossTitle: [] },
      incoming: { citedBy: [], support: { total: 0, part: 0, subjectGroup: 0 } },
      statutoryAuthority: [],
    });
    expect(empty).toContain('Warning: demo material');
    expect(empty).toContain('  (none)');

    const mixed = formatRefsGraph({
      ...graph,
      outgoing: {
        sameTitle: [{ citation: '9.9', available: false }],
        crossTitle: [
          {
            title: 48,
            citation: '52.219-9',
            available: true,
            ecfrUrl: 'https://www.ecfr.gov/current/title-48/section-52.219-9',
          },
        ],
      },
      statutoryAuthority: [{ uscTitle: 38, uscSection: '501 et seq.', scope: 'part', url: null }],
    });
    expect(mixed).toContain('(not in this copy)');
    expect(mixed).toContain('-> 48 CFR § 52.219-9');
    expect(mixed).toContain('[part] 38 U.S.C. 501 et seq.');
  });

  it('keeps the notice of an untitled read, in the data and in the text', () => {
    const own = openTempStore();
    try {
      own.store.markTitlesChosen();
      const graph = buildCitationGraph(new CFRService(own.store, 7).getSection('4.125'));
      expect(graph.notice).toMatch(/holds only CFR Title 38/);
      expect(formatRefsGraph(graph)).toContain(`Notice: ${graph.notice}`);
    } finally {
      own.cleanup();
    }
  });

  it('runs end-to-end against local index and in --demo mode', async () => {
    let out = '';
    const code = await main(['refs', '3.303', '--title', '38'], {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: (chunk) => {
        out += chunk;
      },
      err: () => {},
    });
    expect(code).toBe(0);
    expect(out).toContain('Outgoing references');

    let demoJson = '';
    const demoCode = await main(['refs', '3.303', '--demo', '--json'], {
      env: {},
      out: (chunk) => {
        demoJson += chunk;
      },
      err: () => {},
    });
    expect(demoCode).toBe(0);
    expect(JSON.parse(demoJson).citation).toBe('3.303');
  });
});
