/**
 * The Title 48 slice the FAR/DFARS suites read.
 *
 * One fixture for the parser, the scan and the surfaces: two FAR clauses,
 * two DFARS clauses and one part-15 provision, in an index that holds
 * Title 48 and nothing else. Every fixture is made up: no real clause text,
 * no real company.
 */
import { makeSection, openTempStore, type TempStore } from './helpers.js';
import type { RawSection } from '../src/core/xml.js';

/** The issue date the fixture index carries. */
export const ISSUE_DATE = '2026-04-01';

/** One Title 48 provision of the fixture. */
function provision(
  citation: string,
  part: string,
  chapter: string,
  heading: string,
  text: string,
): RawSection {
  return makeSection({
    title: 48,
    citation,
    chapter,
    part,
    subpart: null,
    path: `/title:48/chapter:${chapter}/part:${part}`,
    heading,
    text,
  });
}

/** Open the fixture store. */
export function openTitle48Store(): TempStore {
  return openTempStore({
    issueDate: ISSUE_DATE,
    sections: [
      provision(
        '52.204-21',
        '52',
        'I',
        'Safeguarding covered contract information.',
        'A FAR clause.',
      ),
      provision('52.212-5', '52', 'I', 'Evaluation of the cost of a bid.', 'A FAR proposal.'),
      provision(
        '252.204-7012',
        '252',
        'II',
        'Safeguarding defense information.',
        'A DFARS clause.',
      ),
      provision(
        '252.204-7021',
        '252',
        'II',
        'Safeguarding defense information.',
        'Another clause.',
      ),
      provision('15.101', '15', 'I', 'Solicitation, award and execution.', 'A part 15 provision.'),
    ],
  });
}
