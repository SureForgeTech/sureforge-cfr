import { afterAll } from 'vitest';
import { storeIndex } from '../src/core/clause-report.js';
import { parseTitleXml } from '../src/core/xml.js';
import { openTempStore } from './helpers.js';

/**
 * The index holds a few shortened, made-up copies of clause sections, put
 * through the real parser so the title line looks the way the sync stores it.
 * The lists are made up.
 */
const section = (citation: string, heading: string, body: string): string =>
  `<DIV8 N="${citation}" TYPE="SECTION"><HEAD>§ ${citation} ${heading}</HEAD>${body}</DIV8>`;

export const XML = `<ECFR><DIV1 N="48" TYPE="TITLE"><HEAD>Title 48</HEAD><DIV3 N="1" TYPE="CHAPTER"><HEAD>Chapter 1</HEAD><DIV5 N="52" TYPE="PART"><HEAD>Part 52</HEAD>
${section(
  '52.204-21',
  'Basic Safeguarding of Covered Contractor Information Systems.',
  '<P>As prescribed in 4.1903, insert the following clause:</P><EXTRACT><HD1>Basic Safeguarding of Covered Contractor Information Systems (NOV 2021)</HD1><P>(a) <I>Definitions.</I> As used in this clause.</P><FP>(End of clause)</FP></EXTRACT>',
)}
${section(
  '52.204-7',
  'System for Award Management.',
  '<P>(a) As prescribed in 4.1105, insert the following provision:</P><HD1>System for Award Management (NOV 2024)</HD1><P>(a) Definitions.</P><FP>(End of provision)</FP>',
)}
${section(
  '52.225-1',
  'Buy American—Supplies.',
  '<P><I>Basic.</I> As prescribed, use the following clause:</P><HD1>BUY AMERICAN—SUPPLIES (FEB 2024)</HD1><P>(a) Text.</P>',
)}
${section(
  '52.204-30',
  'Procurement Integrity.',
  '<P>As prescribed in 4.1201, insert the following clause:</P><EXTRACT><P>Alternate I (NOV 2021)</P><HD1>Procurement  Integrity. (JAN 2023)</HD1><P>(a) Text.</P></EXTRACT>',
)}
${section(
  '52.204-31',
  'Integrity Clause.',
  '<P>As prescribed, insert the following clause:</P><EXTRACT><HD1>Integrity Clause (JAN 2023)</HD1><P>(a) Text.</P><HD1>Integrity Clause (DEC 2019)</HD1></EXTRACT>',
)}
${section(
  '52.219-9',
  'Small Business Subcontracting Plan.',
  '<P>As prescribed, insert the following clause:</P><HD1>Small Business Subcontracting Plan (SEP 2023)</HD1><P>(a) Text.</P>',
)}
${section('52.204-5', '[Reserved]', '<P>[Reserved]</P>')}
${section(
  '52.232-20',
  'Limitation of Cost.',
  '<P>As prescribed, insert this clause:</P><P>Funds available on this order as of June 12, 2024.</P>',
)}
${section('52.252-2', 'Clauses Incorporated by Reference.', '<P>As prescribed, insert this clause.</P><P>(a) Text only (FEB 1998)</P>')}
</DIV5></DIV3></DIV1></ECFR>`;

export const temp = openTempStore({
  // The title line of 52.204-30 holds a run of spaces, which the XML reader
  // would take away; the run of spaces does not matter to the title.
  sections: parseTitleXml(XML).map((row) =>
    row.citation === '52.204-30'
      ? {
          ...row,
          title: 48,
          text: row.text.replace('Procurement Integrity.', 'Procurement  Integrity.'),
        }
      : { ...row, title: 48 },
  ),
});
temp.store.setMeta('title.48.issue_date', '2026-12-01');
afterAll(() => temp.cleanup());

/** The index the reader reads from. */
export const index = storeIndex(temp.store);
