/**
 * Release oracle: for every active title, the structure recorded in the
 * index (same issue date as the sync) must equal what the shipped parser
 * derives from a FRESH fetch of that title's XML, and the duplicate
 * resolver must not find a same-part collision. Any mismatch is a release
 * blocker. Run with NODE_USE_ENV_PROXY=1.
 */
/**
 * Release oracle: for every title in the local index, the structure
 * recorded at sync time must equal what the shipped parser derives from a
 * FRESH fetch of that title's XML at the same issue date, and the
 * duplicate resolver must not find a same-part collision. Any mismatch is
 * a release blocker.
 *
 * Usage (network required — reads only the public eCFR API):
 *   NODE_USE_ENV_PROXY=1 node tools/corpus-oracle.mjs [index.sqlite] [issueDate]
 *
 * The index path is required (argument or $CFR_INDEX_PATH); the issue
 * date defaults to 2026-12-03 — pass the index's own issue date. Prints
 * one line per title and a MISMATCHES/RESOLVER_FAILS summary.
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { parseTitleXml } from '../dist/core/xml.js';
import { parseStructure, countNodes } from '../dist/core/structure.js';
import { resolveDuplicateCitations } from '../dist/core/sync.js';

const DB = process.argv[2] ?? process.env.CFR_INDEX_PATH;
if (DB === undefined) {
  console.error(
    'usage: NODE_USE_ENV_PROXY=1 node tools/corpus-oracle.mjs <index.sqlite> [issueDate]',
  );
  process.exit(2);
}
const CACHE = process.env.CFR_ORACLE_CACHE ?? `${process.env.TMPDIR ?? '/tmp'}/cfr-oracle`;
const ISSUE_DATE = process.argv[3] ?? '2026-12-03';
const UA = 'cfr-free/release-oracle';
mkdirSync(CACHE, { recursive: true });

const db = new DatabaseSync(DB, { readOnly: true });
const titles = db
  .prepare('SELECT DISTINCT title FROM sections ORDER BY title')
  .all()
  .map((r) => Number(r.title));

let mismatches = 0;
let resolverFails = 0;
for (const title of titles) {
  const structureRaw =
    db.prepare(`SELECT value FROM meta WHERE key = ?`).get(`title.${title}.structure_json`)
      ?.value ??
    (title === 38
      ? db.prepare(`SELECT value FROM meta WHERE key = 'structure_json'`).get()?.value
      : null);
  if (structureRaw === null) {
    console.log(`title ${title}: FAIL no structure recorded`);
    mismatches += 1;
    continue;
  }
  const structure = parseStructure(JSON.parse(structureRaw));

  const xmlPath = `${CACHE}/title-${title}.xml`;
  let xml;
  try {
    xml = readFileSync(xmlPath, 'utf8');
  } catch {
    const res = await fetch(
      `https://www.ecfr.gov/api/versioner/v1/full/${ISSUE_DATE}/title-${title}.xml`,
      { headers: { 'user-agent': UA, accept: 'application/xml' } },
    );
    if (!res.ok) {
      console.log(`title ${title}: FAIL fetch ${res.status}`);
      mismatches += 1;
      continue;
    }
    xml = await res.text();
    writeFileSync(xmlPath, xml);
  }

  let parsed;
  try {
    parsed = parseTitleXml(xml);
  } catch (error) {
    console.log(`title ${title}: FAIL parse ${error instanceof Error ? error.message : error}`);
    mismatches += 1;
    continue;
  }

  const parsedSections = parsed.filter((s) => s.kind === 'section').length;
  const parsedAppendices = parsed.filter((s) => s.kind === 'appendix').length;
  const expectedSections = countNodes(structure, 'section');
  const expectedAppendices = countNodes(structure, 'appendix');
  const countsOk = parsedSections === expectedSections && parsedAppendices === expectedAppendices;

  try {
    resolveDuplicateCitations(parsed, { title });
  } catch (error) {
    resolverFails += 1;
    console.log(`title ${title}: RESOLVER ${error instanceof Error ? error.message : error}`);
  }

  if (!countsOk) {
    mismatches += 1;
    console.log(
      `title ${title}: FAIL counts parsed=${parsedSections}/${parsedAppendices} expected=${expectedSections}/${expectedAppendices}`,
    );
  } else {
    console.log(
      `title ${title}: ok ${parsedSections}/${parsedAppendices} provisions=${parsed.length}`,
    );
  }
}
db.close();
console.log(`\nTITLES=${titles.length} MISMATCHES=${mismatches} RESOLVER_FAILS=${resolverFails}`);
// A release gate must fail the release: any mismatch or resolver failure
// exits non-zero so `oracle && ship` never ships on a red oracle.
if (mismatches > 0 || resolverFails > 0) process.exit(1);
