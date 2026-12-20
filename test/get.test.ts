import { afterAll, describe, expect, it } from 'vitest';
import { main, parseArgs } from '../src/cli.js';
import { formatGetSection } from '../src/commands/get.js';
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
      text: 'Service connection principles. See § 4.130 and 28 CFR 16.3.',
      markdown: 'Service connection principles. See **§ 4.130** and 28 CFR 16.3.',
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

describe('cfr-free get CLI', () => {
  it('parses get arguments and rejects invalid flags', () => {
    expect(
      parseArgs(['get', '38 CFR 3.303', '--format', 'json', '--refs', '--cited-by', '--demo']),
    ).toEqual({
      command: 'get',
      citation: '38 CFR 3.303',
      format: 'json',
      refs: true,
      citedBy: true,
      demo: true,
    });
    expect(parseArgs(['get', '3.303', '--title=38', '--format=text'])).toEqual({
      command: 'get',
      citation: '3.303',
      title: 38,
      format: 'text',
      refs: false,
      citedBy: false,
    });
    expect(() => parseArgs(['get'])).toThrow(/requires a citation/);
    expect(() => parseArgs(['get', '3.303', '--format=xml'])).toThrow(/must be md, text, or json/);
    expect(() => parseArgs(['get', '3.303', '--bogus'])).toThrow(/unknown option/);
  });

  it('formats provisions in md, text, and json with optional refs and cited-by', () => {
    const section = service.getSection('3.303', 38);
    const md = formatGetSection(section, { format: 'md', refs: true, citedBy: true });
    expect(md).toContain('# 38 CFR § 3.303 — Principles relating to service connection.');
    expect(md).toContain('## References');
    expect(md).toContain('§ 4.130');
    expect(md).toContain('28 CFR 16.3 (not in this copy)');
    expect(md).toContain('## Cited by');
    expect(md).toContain('38 CFR § 4.130');

    const text = formatGetSection(section, { format: 'text' });
    expect(text).toContain('38 CFR § 3.303 — Principles relating to service connection.');
    expect(text).not.toContain('# 38 CFR');

    const emptyRefs = formatGetSection(
      {
        ...section,
        kind: 'appendix',
        citation: 'Appendix A to Part 4',
        sourceUrlAtIndexDate: null,
        sourceUrlGap: 'part-scoped key — open on eCFR',
        references: [],
        crossReferences: [],
        citedBy: [],
        notice: 'Index stale',
      },
      { format: 'text', refs: true, citedBy: true },
    );
    expect(emptyRefs).toContain('38 CFR Appendix A to Part 4');
    expect(emptyRefs).toContain('Source: part-scoped key — open on eCFR');
    expect(emptyRefs).toContain('Notice: Index stale');
    expect(emptyRefs).toContain('References:\n- None');
    expect(emptyRefs).toContain('Cited by:\n- None');

    const json = JSON.parse(formatGetSection(section, { format: 'json' })) as { citation: string };
    expect(json.citation).toBe('3.303');
  });

  it('runs end-to-end against a local index and in --demo mode', async () => {
    let localOut = '';
    const localCode = await main(['get', '3.303', '--title', '38', '--refs'], {
      env: { CFR_INDEX_PATH: temp.indexPath, CFR_AUTO_SYNC: '0' },
      out: (chunk) => {
        localOut += chunk;
      },
      err: () => {},
    });
    expect(localCode).toBe(0);
    expect(localOut).toContain('Principles relating to service connection.');

    let demoOut = '';
    const demoCode = await main(['get', '3.303', '--demo', '--format=json'], {
      env: {},
      out: (chunk) => {
        demoOut += chunk;
      },
      err: () => {},
    });
    expect(demoCode).toBe(0);
    expect(JSON.parse(demoOut).citation).toBe('3.303');

    let demoMdOut = '';
    const demoMdCode = await main(['get', '3.303', '--demo'], {
      env: {},
      out: (chunk) => {
        demoMdOut += chunk;
      },
      err: () => {},
    });
    expect(demoMdCode).toBe(0);
    expect(demoMdOut).toContain('demo material');
  });
});
