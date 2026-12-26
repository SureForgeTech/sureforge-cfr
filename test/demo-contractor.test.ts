import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEMO_CONTRACTOR_ISSUE_DATE,
  DEMO_CONTRACTOR_SECTIONS,
  DEMO_ISSUE_DATE,
  openDemoStore,
} from '../src/core/demo-data.js';
import { CFRService } from '../src/core/service.js';
import { browseSectionCitations } from './helpers.js';

/**
 * The sha256 of every contractor excerpt's TEXT AS FETCHED, with the source
 * it was fetched from.
 *
 * The text was fetched on 2026-12-25 from the eCFR's own service and read
 * with this repository's XML parser (src/core/xml.ts), which is the reading
 * a live sync stores:
 *
 *   https://www.ecfr.gov/api/versioner/v1/full/2026-12-22/title-48.xml
 *   https://www.ecfr.gov/api/versioner/v1/full/2026-12-22/title-32.xml
 *
 * 2026-12-22 is the eCFR "up to date as of" date for both titles — the
 * date the text is of, and the date the demo records for it.
 *
 * The digest covers the fetched text: the stored text is the demo's own
 * citation line (its first line) followed by the eCFR's text, and the
 * digest is taken over the part that is the eCFR's. So each constant is
 * the digest a fresh fetch and parse of the same date reproduces — it is
 * not the digest of a string this repository wrote — and a reworded,
 * reflowed or truncated excerpt fails here, offline.
 */
const CONTRACTOR_SOURCES: readonly {
  readonly citation: string;
  readonly title: number;
  readonly sha256: string;
}[] = [
  {
    citation: '52.204-21',
    title: 48,
    sha256: '6faabad1680faaab0cde9f2d06c73ca0258c64dcce3c4156cef82adbfbda957f',
  },
  {
    citation: '252.204-7012',
    title: 48,
    sha256: '5f7258a973266587c50abc06cede8a45bd07ffbddc1750f2e9722c048400db7c',
  },
  {
    citation: '170.1',
    title: 32,
    sha256: '4262d70cd031b7cd44d93f7d19e8e55e5e8b208653aa56944ef94d3d10a069c1',
  },
  {
    citation: '170.3',
    title: 32,
    sha256: 'fe850bb1073b58456bea67f3fe18b94112197f1daf83bf1797caa5665e7f8add',
  },
  {
    citation: '170.23',
    title: 32,
    sha256: '77b0eaffc74463c0276a2e5e73e1981b570cf5078adb54efb6bed2970afc9697',
  },
];

const digest = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/**
 * The text as fetched: the stored text without the demo's own citation line
 * (its first line), which is the demo's and not the eCFR's.
 */
const fetchedText = (text: string): string => {
  const marker = text.indexOf('\n\n');
  return marker === -1 ? '' : text.slice(marker + 2);
};

/**
 * The demo's citation line: the citation and the heading, with the number
 * written once even where the stored heading keeps it (the FAR and DFARS
 * headings).
 */
const citationLine = (citation: string, heading: string): string => {
  const title = heading.startsWith(`${citation} `) ? heading.slice(citation.length + 1) : heading;
  return `§ ${citation} ${title}`;
};

describe('the contractor demo excerpts', () => {
  it('holds the contractor provisions of Titles 32 and 48 beside the Title 38 ones', () => {
    const store = openDemoStore();
    try {
      expect(store.storeSummary().titles).toEqual([32, 38, 48]);
      expect(store.countSections(38)).toBe(5);
      expect(store.countSections(32)).toBe(3);
      expect(store.countSections(48)).toBe(2);
      // Each title keeps its own issue date: the contractor text is of
      // 2026-12-22, the Title 38 excerpts of the date they were read at.
      expect(store.getMeta('title.32.issue_date')).toBe(DEMO_CONTRACTOR_ISSUE_DATE);
      expect(store.getMeta('title.48.issue_date')).toBe(DEMO_CONTRACTOR_ISSUE_DATE);
      expect(store.getMeta('title.38.issue_date')).toBe(DEMO_ISSUE_DATE);
      expect(store.getMeta('issue_date')).toBe(DEMO_ISSUE_DATE);
    } finally {
      store.close();
    }
  });

  it('reads every contractor provision, with its citation, heading and date', () => {
    const store = openDemoStore();
    const service = new CFRService(store, 7, undefined, undefined, { demo: true });
    try {
      const clause = service.getSection('52.204-21');
      expect(clause.title).toBe(48);
      // The FAR and DFARS headings keep their number, exactly as a live
      // sync stores them (the parser drops only a "§ <citation>" prefix).
      expect(clause.heading).toBe(
        '52.204-21 Basic Safeguarding of Covered Contractor Information Systems.',
      );
      expect(clause.issueDate).toBe(DEMO_CONTRACTOR_ISSUE_DATE);
      expect(clause.demo).toBe(true);

      const dfars = service.getSection('252.204-7012');
      expect(dfars.title).toBe(48);
      expect(dfars.heading).toBe(
        '252.204-7012 Safeguarding Covered Defense Information and Cyber Incident Reporting.',
      );
      expect(dfars.issueDate).toBe(DEMO_CONTRACTOR_ISSUE_DATE);

      const cmmc = service.getSection('170.23');
      expect(cmmc.title).toBe(32);
      expect(cmmc.heading).toContain('subcontractors');
      expect(cmmc.issueDate).toBe(DEMO_CONTRACTOR_ISSUE_DATE);
    } finally {
      store.close();
    }
  });

  it('finds the contractor provisions with a normal search', () => {
    const store = openDemoStore();
    const service = new CFRService(store, 7, undefined, undefined, { demo: true });
    try {
      const cui = service.search({ query: 'controlled unclassified information' });
      expect(cui.hits.map((hit) => hit.citation)).toContain('170.1');
      expect(cui.hits.map((hit) => hit.citation)).toContain('52.204-21');
      // Every hit names its own authority.
      expect(cui.hits.find((hit) => hit.citation === '170.1')?.title).toBe(32);
      expect(cui.hits.find((hit) => hit.citation === '52.204-21')?.title).toBe(48);

      const incident = service.search({ query: 'cyber incident reporting' });
      expect(incident.hits.map((hit) => hit.citation)).toContain('252.204-7012');

      const flowDown = service.search({ query: 'CMMC requirements to subcontractors' });
      expect(flowDown.hits.map((hit) => hit.citation)).toContain('170.23');
    } finally {
      store.close();
    }
  });

  it('stores the text fetched from the eCFR, unchanged', () => {
    const store = openDemoStore();
    try {
      for (const source of CONTRACTOR_SOURCES) {
        const row = store.getSection(source.citation, 'section', source.title);
        expect(row, `${source.title} CFR ${source.citation} must be in the demo`).not.toBeNull();
        // The demo's own citation line is the demo's; the text under it is
        // the eCFR's, and the digest is the one a fresh fetch reproduces.
        expect(row?.text.slice(0, row.text.indexOf('\n\n'))).toBe(
          citationLine(source.citation, row?.heading ?? ''),
        );
        expect(digest(fetchedText(row?.text ?? ''))).toBe(source.sha256);
      }
      // The digests cover every contractor excerpt, so a new one cannot slip
      // in without one.
      expect(DEMO_CONTRACTOR_SECTIONS).toHaveLength(CONTRACTOR_SOURCES.length);
    } finally {
      store.close();
    }
  });

  it('reaches every contractor excerpt by browsing down to it', () => {
    const store = openDemoStore();
    const service = new CFRService(store, 7, undefined, undefined, { demo: true });
    try {
      for (const title of [32, 48]) {
        const indexed = store
          .allSections()
          .filter((row) => row.title === title && row.kind === 'section');
        expect(indexed.length).toBeGreaterThan(0);

        // Browsing down the stored tree reaches EVERY indexed excerpt: the
        // tree's subparts carry the sections as children, so the walk never
        // dead-ends on an empty subpart.
        const reachable = browseSectionCitations(service, title);
        expect([...reachable].sort()).toEqual(indexed.map((row) => row.citation).sort());

        // And each excerpt the walk reached opens: it names its own title
        // and carries the text that was indexed.
        for (const row of indexed) {
          const opened = service.getSection(row.citation, title);
          expect(opened.title, `${title} CFR ${row.citation}`).toBe(title);
          expect(opened.text).toBe(row.text);
          expect(opened.issueDate).toBe(DEMO_CONTRACTOR_ISSUE_DATE);
        }
      }
    } finally {
      store.close();
    }
  });

  it('lists the contractor provisions under their own subpart in the demo tree', () => {
    const store = openDemoStore();
    const service = new CFRService(store, 7, undefined, undefined, { demo: true });
    try {
      const cmmcGeneral = service.browse({
        title: 32,
        subtitle: 'A',
        chapter: 'I',
        subchapter: 'G',
        part: '170',
        subpart: 'A',
      });
      expect(cmmcGeneral.children.map((child) => child.identifier)).toEqual(['170.1', '170.3']);
      expect(cmmcGeneral.children.every((child) => child.type === 'section')).toBe(true);

      const cmmcElements = service.browse({
        title: 32,
        subtitle: 'A',
        chapter: 'I',
        subchapter: 'G',
        part: '170',
        subpart: 'D',
      });
      expect(cmmcElements.children.map((child) => child.identifier)).toEqual(['170.23']);

      const far = service.browse({
        title: 48,
        chapter: '1',
        subchapter: 'H',
        part: '52',
        subpart: '52.2',
      });
      expect(far.children.map((child) => child.identifier)).toEqual(['52.204-21']);

      const dfars = service.browse({
        title: 48,
        chapter: '2',
        subchapter: 'H',
        part: '252',
        subpart: '252.2',
      });
      expect(dfars.children.map((child) => child.identifier)).toEqual(['252.204-7012']);
    } finally {
      store.close();
    }
  });

  it('keeps the Title 38 demo as it was', () => {
    const store = openDemoStore();
    try {
      const ptsd = store.getSection('4.130', 'section');
      expect(ptsd?.text).toContain('Diagnostic Code 9411');
      expect(ptsd?.issueDate).toBe(DEMO_ISSUE_DATE);
      const search = store.search({ query: 'PTSD', page: 1, perPage: 10 });
      expect(search.hits[0]?.citation).toBe('4.130');
    } finally {
      store.close();
    }
  });
});
