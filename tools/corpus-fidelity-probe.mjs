#!/usr/bin/env node
/**
 * Corpus fidelity probe — dated, reproducible inventory of the constructs the
 * eCFR document uses and what the current parser does with each of them.
 *
 * Usage:
 *   node tools/corpus-fidelity-probe.mjs [YYYY-MM-DD] [--title N|all]
 *
 * The date defaults to the current issue date resolved from titles.json.
 * The title defaults to 38; `--title N` (or `--title=N`) selects another
 * CFR title; `--title all` probes every ACTIVE title from the live
 * catalog (reserved titles such as 35 are skipped and named), continuing
 * past per-title failures and exiting non-zero if any title failed.
 * The
 * document's SHA-256 and byte length are printed, so every number below can
 * be tied to an exact document snapshot (the upstream document is mutable:
 * these counts are a dated snapshot, never a test expectation).
 *
 * Network notes (both measured, not assumed):
 * - The full-title endpoint answers 406 unless the request's Accept-Encoding
 *   permits compression ("This endpoint requires response compression",
 *   supportCode 11). This script therefore sends `Accept-Encoding: gzip` and
 *   decodes the response itself.
 * - The structure/titles endpoints answer fine without compression.
 *
 * The probe writes nothing: it prints a deterministic, count-only report and
 * exits non-zero on a fetch or parse failure (in `--title all` mode: when
 * any probed title failed).
 */

import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const BASE_URL = 'https://www.ecfr.gov/api/versioner/v1';
const DEFAULT_TITLE = 38;

function parseTitleValue(raw) {
  if (raw === 'all') return 'all';
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 99) {
    throw new Error(`invalid --title ${JSON.stringify(raw)}: expected a CFR title number (1-99)`);
  }
  return value;
}

/**
 * Command-line selection: an optional positional issue date plus `--title`
 * in either form, in any position. Defaults preserve the historical
 * invocation exactly (no args -> latest Title 38 date).
 */
export function parseProbeArgs(argv) {
  let title = DEFAULT_TITLE;
  let issueDate;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--title') {
      title = parseTitleValue(argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith('--title=')) {
      title = parseTitleValue(arg.slice('--title='.length));
      continue;
    }
    if (issueDate === undefined) issueDate = arg;
  }
  return { issueDate, title };
}

/** The full-title XML endpoint for one issue date and title number. */
export function titleXmlUrl(issueDate, title) {
  return `${BASE_URL}/full/${issueDate}/title-${title}.xml`;
}

/**
 * Slice a title document into its DIV8/DIV9 blocks — sections and
 * appendices, closing each on its OWN tag. Citation strings are taken
 * verbatim from the `N` attribute, so four-digit parts (Title 12 Part
 * 1026) and hyphenated sections (26 CFR 1.162-1) slice exactly like
 * Title 38's. Extracted from main()'s accounting loop so the slicing is
 * testable offline on synthetic non-Title-38 fixtures.
 */
export function splitBlocks(xml) {
  const blocks = [];
  const blockPattern = /<DIV(?:8|9) N="([^"]+)"[^>]*>/g;
  let match;
  while ((match = blockPattern.exec(xml)) !== null) {
    const start = match.index;
    const end8 = xml.indexOf('</DIV8>', start);
    const end9 = xml.indexOf('</DIV9>', start);
    const end = end9 > 0 && (end8 === -1 || end9 < end8) ? end9 : end8;
    blocks.push({
      citation: match[1],
      start,
      block: xml.slice(start, end === -1 ? undefined : end),
    });
  }
  return blocks;
}

/** Construct classes inventoried, with the element names that carry them. */
const CLASSES = [
  { key: 'FP', label: 'footnotes (<FP>)', tags: ['FP'], labelled: false, anchored: false },
  { key: 'NOTE', label: 'notes (<NOTE>)', tags: ['NOTE'], labelled: false, anchored: false },
  {
    key: 'EDNOTE',
    label: 'editorial notes (<EDNOTE>)',
    tags: ['EDNOTE'],
    labelled: false,
    anchored: false,
  },
  { key: 'HD2', label: 'sub-headings (<HD2>)', tags: ['HD2'], labelled: false, anchored: false },
  {
    key: 'EXTRACT',
    label: 'extracts (<EXTRACT>)',
    tags: ['EXTRACT'],
    labelled: false,
    anchored: false,
  },
  {
    key: 'CITA',
    label: 'source credits (<CITA>)',
    tags: ['CITA'],
    labelled: false,
    anchored: false,
  },
  {
    key: 'SECAUTH',
    label: 'authority notes (<SECAUTH>)',
    tags: ['SECAUTH'],
    labelled: false,
    anchored: false,
  },
  {
    key: 'TFOOT',
    label: 'table footers (<TFOOT>)',
    tags: ['TFOOT'],
    labelled: false,
    anchored: false,
  },
  {
    key: 'GPH',
    label: 'graphic placeholders (<GPH>)',
    tags: ['GPH'],
    labelled: false,
    anchored: false,
  },
  {
    key: 'FORMULA',
    label: 'formulas (<FORMULA>)',
    tags: ['FORMULA'],
    labelled: false,
    anchored: false,
  },
  { key: 'IMG', label: 'images (<img>)', tags: ['img'], labelled: true, anchored: true },
];

/**
 * Bound on one upstream fetch. The probe downloads whole titles (up to
 * ~157 MB), so this is generous — it exists so a stalled connection fails
 * in minutes with the URL named, instead of hanging the run indefinitely
 * on undici's defaults alone.
 */
const FETCH_TIMEOUT_MS = 600_000;

export async function fetchWithEncoding(url, accept, timeoutMs = FETCH_TIMEOUT_MS) {
  const response = await fetch(url, {
    headers: { accept: accept, 'accept-encoding': 'gzip', 'user-agent': 'cfr-free/fidelity-probe' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`upstream HTTP ${response.status} for ${url}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  // Node's fetch may have already decompressed the body; decompress only if
  // the gzip magic bytes are still present (otherwise gunzip throws).
  const stillCompressed = buffer.length > 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
  return stillCompressed ? gunzipSync(buffer) : buffer;
}

/**
 * Plan a probe run from a titles.json catalog (shapes mirror the sync
 * catalog classification in src/core/ecfr.ts `getSyncTitles`): a title is
 * reserved when the catalog says so, or — with no reserved flag — when
 * both date fields are present and null (a MISSING date field is not
 * null: the sync catalog schema requires string-or-null, and its
 * classification treats a missing field as active, so the probe does
 * the same and lets the runner fail that title honestly). `--title all` probes the active titles in
 * ascending order and names the reserved ones it skips; a single-title
 * selection always probes exactly that title (its date may be null, which
 * the runner records as that title's failure). A positional requested
 * date overrides every catalog date.
 */
export function planProbeTitles(selection, catalog, requestedDate) {
  const catalogDate = (entry) => {
    const date = entry?.up_to_date_as_of ?? entry?.latest_issue_date;
    return date === undefined ? null : date;
  };
  // Wrong-TYPED fields are a contract refusal, like the sync catalog
  // schema (titlesSchema in src/core/ecfr.ts): a missing field is fine
  // (active semantics above), but `reserved: "true"` or a numeric date
  // must fail loudly instead of being planned into a nonsense fetch.
  const assertEntryTypes = (entry) => {
    if (
      'reserved' in entry &&
      entry.reserved !== undefined &&
      typeof entry.reserved !== 'boolean'
    ) {
      throw new Error(
        `titles.json entry for title ${entry.number} has a non-boolean reserved flag`,
      );
    }
    for (const field of ['up_to_date_as_of', 'latest_issue_date']) {
      const value = entry[field];
      if (value !== undefined && value !== null && typeof value !== 'string') {
        throw new Error(`titles.json entry for title ${entry.number} has an invalid ${field}`);
      }
    }
  };
  if (selection !== 'all') {
    // Same catalog hygiene as the all-loop: every entry's number is
    // validated (a null entry fails cleanly, not with a raw TypeError),
    // every matching duplicate gets its field types checked, and the
    // first non-null date among duplicates wins.
    let date = null;
    for (const entry of catalog) {
      if (!Number.isInteger(entry?.number) || entry.number < 1 || entry.number > 50) {
        throw new Error(
          `titles.json entry has an invalid title number: ${JSON.stringify(entry?.number)}`,
        );
      }
      if (entry.number !== selection) continue;
      assertEntryTypes(entry);
      if (date === null) date = catalogDate(entry);
    }
    return {
      titles: [selection],
      reserved: [],
      dates: new Map([[selection, requestedDate ?? date]]),
    };
  }
  const active = new Set();
  const reservedSet = new Set();
  const dates = new Map();
  for (const entry of catalog) {
    if (!Number.isInteger(entry?.number) || entry.number < 1 || entry.number > 50) {
      throw new Error(
        `titles.json entry has an invalid title number: ${JSON.stringify(entry?.number)}`,
      );
    }
    assertEntryTypes(entry);
    const isReserved =
      entry.reserved === true ||
      (entry.reserved === undefined &&
        entry.up_to_date_as_of === null &&
        entry.latest_issue_date === null);
    if (isReserved) reservedSet.add(entry.number);
    else {
      active.add(entry.number);
      const date = requestedDate ?? catalogDate(entry);
      if (!dates.has(entry.number) || (dates.get(entry.number) === null && date !== null)) {
        dates.set(entry.number, date);
      }
    }
  }
  // Catalog-level invariants mirror getSyncTitles: an empty active set is
  // a malformed catalog, never a successful "0 probed" run; reserved and
  // active stay disjoint even if the catalog repeats a title.
  if (active.size === 0) throw new Error('eCFR lists no active CFR titles');
  const titles = [...active].sort((a, b) => a - b);
  const reserved = [...reservedSet].filter((title) => !active.has(title)).sort((a, b) => a - b);
  return { titles, reserved, dates };
}

async function fetchTitleCatalog() {
  const buffer = await fetchWithEncoding(`${BASE_URL}/titles.json`, 'application/json');
  const payload = JSON.parse(buffer.toString('utf8'));
  if (!Array.isArray(payload?.titles)) throw new Error('titles.json did not list any titles');
  return payload.titles;
}

async function resolveIssueDate(title = DEFAULT_TITLE) {
  const buffer = await fetchWithEncoding(`${BASE_URL}/titles.json`, 'application/json');
  const payload = JSON.parse(buffer.toString('utf8'));
  const entry = payload.titles.find((candidate) => candidate.number === title);
  if (!entry) throw new Error(`title ${title} missing from titles.json`);
  return entry.up_to_date_as_of ?? entry.latest_issue_date;
}

/**
 * Element name -> a pattern that matches EXACTLY that element name.
 *
 * EXACT tag name: `<FP>` must not match `<FP-1>`/`<FP-2>`. A word boundary
 * after the tag name (`\b`) is NOT exact — a hyphen is a non-word character,
 * so `\b` sits between "FP" and the "-" of "<FP-1>" and the pattern matches
 * the LIST ITEM. The capture then runs from the list item to the next `</FP>`
 * close tag, so the "fragment" is a span that exists nowhere in the rendered
 * output and the provision is reported as `lost` — a measurement artifact
 * that reads exactly like lost content. Hence the tag name is followed by
 * `(?=\s|>)`: whitespace-and-attributes, or the closing ">" — never a
 * hyphen, a digit or any other continuation of the name.
 *
/**
 * Element name -> the pattern that finds its OPEN tag, and nothing else.
 *
 * The exactness rule lives in the lookahead: the tag name must be followed
 * by whitespace or `>`, never a hyphen or a digit — `<FP-1>` must not match
 * `<FP>` (that produced fragments spanning a span that exists nowhere in
 * the rendered output, and read as lost content).
 *
 * The tag's END is deliberately not matched here: a `>` inside a quoted
 * attribute (`<FP title="a>b">`) would end a `[^>]*` match in the wrong
 * place, and making the pattern quote-aware trips the repo's ReDoS linter
 * (`security/detect-unsafe-regex`) with its nested quantifiers. So
 * `elementText` ends the tag with the quote-aware scanner and then locates
 * the matching close tag itself.
 *
 * A LITERAL pattern per element name — not built from a variable (that
 * trips semgrep detect-non-literal-regexp, which the pre-commit scan
 * enforces) and not one shared alternation.
 */
export const ELEMENT_PATTERNS = {
  FP: /<FP(?=\s|>)/gi,
  NOTE: /<NOTE(?=\s|>)/gi,
  EDNOTE: /<EDNOTE(?=\s|>)/gi,
  HD2: /<HD2(?=\s|>)/gi,
  EXTRACT: /<EXTRACT(?=\s|>)/gi,
  CITA: /<CITA(?=\s|>)/gi,
  SECAUTH: /<SECAUTH(?=\s|>)/gi,
  TFOOT: /<TFOOT(?=\s|>)/gi,
  GPH: /<GPH(?=\s|>)/gi,
  FORMULA: /<FORMULA(?=\s|>)/gi,
};

const NAMED_XML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** Block-level element names — copied from `BLOCK_TAGS` in src/core/xml.ts. */
const BLOCK_TAGS = new Set([
  'P',
  'FP',
  'HEAD',
  'TABLE',
  'CITA',
  'SECAUTH',
  'NOTE',
  'EDNOTE',
  'EXTRACT',
]);

/** Always rendered per text node (renderLabelled → renderBlocks). */
const ALWAYS_NODE = new Set(['FP', 'EXTRACT']);
/** Always rendered as one string (renderBlock / renderTable). */
const ALWAYS_JOINED = new Set(['HD2', 'CITA', 'SECAUTH']);
/** Rendered with table-cell semantics at the top level (renderTable). */
const ALWAYS_TABLE = new Set(['TFOOT']);

/**
 * Index just past the comment / processing-instruction / CDATA construct
 * starting at `i`, or -1 when `i` does not start one.
 *
 * CDATA uses `substring(i + 9, indexOf(']]>'))` deliberately: when the
 * `]]>` comes before `i + 9` (a malformed `<![x]]>`), `substring` swaps its
 * arguments — exactly what fast-xml-parser does, and the reason its output
 * for that malformed input looks garbled.
 */
function skipConstruct(input, i) {
  if (input.startsWith('<!--', i)) {
    const end = input.indexOf('-->', i + 4);
    return end === -1 ? input.length : end + 3;
  }
  if (input.charCodeAt(i + 1) === 63 /* ? */) {
    const end = input.indexOf('?>', i + 2);
    return end === -1 ? input.length : end + 2;
  }
  if (input.charCodeAt(i + 1) === 33 /* ! */ && input.charCodeAt(i + 2) === 91 /* [ */) {
    const end = input.indexOf(']]>', i);
    return end === -1 ? input.length : end + 3;
  }
  return -1;
}

/** The `>` that ends the tag starting at `start`, honouring quoted values. */
function findTagEnd(input, start) {
  let quote = 0;
  for (let j = start + 1; j < input.length; j += 1) {
    const code = input.charCodeAt(j);
    if (quote !== 0) {
      if (code === quote) quote = 0;
      continue;
    }
    if (code === 34 /* " */ || code === 39 /* ' */) {
      quote = code;
      continue;
    }
    if (code === 62 /* > */) return j;
  }
  return input.length - 1;
}

/**
 * The CDATA content window, reproducing the parser's
 * `t.substring(l + 9, indexOf(']]>', l))` exactly — including the part
 * that looks like a bug: when the start is past the end, `substring`
 * swaps its arguments, and the window can reach PAST the captured content
 * into whatever follows it. That is why a malformed `<![x]]>` yields
 * `]]>B<` (the `<` of the following close tag) in the index: the probe
 * must produce the same characters or the provision reads as lost.
 */
function cdataWindow(input, after, start, close) {
  if (start <= close) return input.slice(start, close);
  const inInput = input.slice(close, Math.min(start, input.length));
  const overflow = start > input.length ? after.slice(0, start - input.length) : '';
  return inInput + overflow;
}

/**
 * Split raw inner XML into top-level segments: text, CDATA (verbatim) and
 * elements (with the exact span of their content). Comments and PIs are
 * consumed and contribute nothing — the parser drops them too.
 *
 * `after` is the text that follows the scanned range in the same document
 * (see cdataWindow); it is empty for structure checks.
 */
function scanTopLevel(input, after = '') {
  const segments = [];
  const stack = [];
  let textStart = 0;
  let i = 0;
  const flushText = (end) => {
    if (end > textStart && stack.length === 0) {
      segments.push({ kind: 'text', value: input.slice(textStart, end), start: textStart, end });
    }
    textStart = end;
  };
  while (i < input.length) {
    const code = input.charCodeAt(i);
    if (code !== 60 /* '<' */) {
      i += 1;
      continue;
    }
    if (input.charCodeAt(i + 1) === 33 /* ! */ && input.charCodeAt(i + 2) === 91 /* [ */) {
      // CDATA: content is emitted verbatim (it is never decoded at parse),
      // and the substring arguments are deliberately in the parser's order
      // so a malformed `<![x]]>` reproduces its garbled output too. Only at
      // THIS level: nested CDATA belongs to its parent's content slice and
      // is re-scanned when that slice is walked.
      flushText(i);
      const close = input.indexOf(']]>', i);
      if (stack.length === 0) {
        segments.push({
          kind: 'cdata',
          value: close === -1 ? '' : cdataWindow(input, after, i + 9, close),
          start: i,
          end: close === -1 ? input.length : close + 3,
        });
      }
      i = close === -1 ? input.length : close + 3;
      textStart = i;
      continue;
    }
    if (input.charCodeAt(i + 1) === 63 /* ? */) {
      // A PI emits no text, but it can set the document version, so it is
      // emitted for extractItems to apply — in document order, which is what
      // makes the version positional exactly as the parser's is. Only at THIS
      // level: a nested PI is applied when its parent's slice is walked.
      const end = input.indexOf('?>', i + 2);
      const stop = end === -1 ? input.length : end + 2;
      flushText(i);
      if (stack.length === 0) {
        segments.push({
          kind: 'pi',
          value: input.slice(i + 2, end === -1 ? input.length : end),
          start: i,
          end: stop,
        });
      }
      i = stop;
      textStart = i;
      continue;
    }
    const skip = skipConstruct(input, i);
    if (skip !== -1) {
      flushText(i);
      i = skip;
      textStart = i;
      continue;
    }
    const name = /^<\/?([A-Za-z][\w-]*)/.exec(input.slice(i, i + 80));
    if (name === null) {
      // Not a named tag, but the parser still consumes it as one: readTagExp
      // eats everything to the next '>' (`a < b`, `a<1>b`, `a<!!x>b` all lose
      // the bracketed text in the index). Leaving it in the run would put
      // characters in the probe's fragment that the index never holds.
      flushText(i);
      i = findTagEnd(input, i) + 1;
      textStart = i;
      continue;
    }
    flushText(i);
    const isClose = input.charCodeAt(i + 1) === 47; /* / */
    if (isClose) {
      const open = stack.pop();
      // Only a DIRECT child of this scan is emitted here. A deeper element
      // belongs to its parent's content slice and is re-scanned when that
      // slice is walked; emitting it here as well would yield it twice, and
      // the probe's fragment would contain characters the index never
      // repeats (`<NOTE><P>a<E>x</E>b</P></NOTE>` -> `xx` vs `x`).
      if (open !== undefined && open.name === name[1] && stack.length === 0) {
        segments.push({
          kind: 'element',
          name: name[1],
          start: open.start,
          end: findTagEnd(input, i) + 1,
          contentStart: open.contentStart,
          contentEnd: i,
        });
      }
      i = findTagEnd(input, i) + 1;
      textStart = i;
      continue;
    }
    const end = findTagEnd(input, i);
    const selfClosing = input.charCodeAt(end - 1) === 47; /* / */
    if (selfClosing) {
      if (stack.length === 0) {
        segments.push({
          kind: 'element',
          name: name[1],
          start: i,
          end: end + 1,
          contentStart: end,
          contentEnd: end,
        });
      }
    } else {
      stack.push({ name: name[1], start: i, contentStart: end + 1 });
    }
    i = end + 1;
    textStart = i;
  }
  flushText(input.length);
  // Anything still open at end-of-input: emit it so nothing is silently lost.
  while (stack.length > 0) {
    const open = stack.pop();
    if (stack.length > 0) continue; // belongs to an unclosed parent's slice
    segments.push({
      kind: 'element',
      name: open.name,
      start: open.start,
      end: input.length,
      contentStart: open.contentStart,
      contentEnd: input.length,
    });
  }
  return segments;
}

/** True when `content` contains an element start (construct-aware). */
function hasElementChild(content) {
  let i = 0;
  while (i < content.length) {
    if (content.charCodeAt(i) !== 60) {
      i += 1;
      continue;
    }
    const skip = skipConstruct(content, i);
    if (skip !== -1) {
      i = skip;
      continue;
    }
    const next = content.charCodeAt(i + 1);
    const isName =
      (next >= 65 && next <= 90) || (next >= 97 && next <= 122) || next === 95 || next === 58;
    if (isName) return true;
    i += 1;
  }
  return false;
}

const SPACE_RE = /\s/;

/**
 * The version a processing instruction SETS, or null when it sets none
 * (no valued attributes). A PI carrying any valued attribute resets the
 * version to 1.0 unless it also carries `version`. Attributes are read the
 * way the parser's `attrsRegx` reads them —
 * `/([^\s=]+)\s*(=\s*(?:"([^"]*)"|'([^']*)'))?/gm` — so `x-version` is not
 * `version`, a value that merely CONTAINS `version=` is not it either, and
 * the last occurrence wins, because the attributes map is assigned in
 * order. `Number(v) || 1` then converts and only 1.1 stays 1.1.
 */
function piVersion(content) {
  // A scanner rather than the `attrsRegx` regex itself: the repo's ReDoS
  // linter rejects that pattern (nested quantifiers) and a bounded rewrite
  // of it was rejected too, so the same reading is done by hand — name up
  // to whitespace or '=', then optional whitespace, '=', whitespace, and a
  // QUOTED value (attrsRegx has no unquoted branch). The last `version`
  // wins, because the parser's attributes map is assigned in order.
  //
  // The target matters: readTagExp splits at the first whitespace, and with
  // none it keeps the leading '?' in the tag expression, so
  // `<?version="1.1"?>` yields an attribute named `?version`, not `version`.
  const sep = content.search(/\s/);
  const attrs = sep === -1 ? `?${content}` : content.slice(sep + 1);
  let declared = null;
  let hasValued = false;
  let i = 0;
  while (i < attrs.length) {
    while (i < attrs.length && SPACE_RE.test(attrs[i])) i += 1;
    if (i >= attrs.length) break;
    const nameStart = i;
    while (i < attrs.length && !SPACE_RE.test(attrs[i]) && attrs[i] !== '=') i += 1;
    // No namespace stripping: resolveNameSpace only strips a prefix when
    // removeNSPrefix is set, the parser defaults it to false, and
    // src/core/xml.ts never sets it — so `x:version` is stored as-is, the
    // `version` lookup misses, and the PI resets to 1.0 like any other
    // valued attribute without a version.
    const name = attrs.slice(nameStart, i);
    while (i < attrs.length && SPACE_RE.test(attrs[i])) i += 1;
    let value = null;
    if (attrs[i] === '=') {
      i += 1;
      while (i < attrs.length && SPACE_RE.test(attrs[i])) i += 1;
      const quote = attrs[i];
      if (quote === '"' || quote === "'") {
        i += 1;
        const valueStart = i;
        while (i < attrs.length && attrs[i] !== quote) i += 1;
        value = attrs.slice(valueStart, i);
        i += 1;
      }
    }
    if (value !== null) {
      hasValued = true;
      if (name === 'version') declared = value;
    }
    // An empty name can only happen at a '=', which is consumed above, so
    // every iteration advances — no progress guard is needed.
  }
  // No valued attribute: buildAttributesMap yields nothing and the parser
  // never calls setXmlVersion — the current version stands.
  if (!hasValued) return null;
  // Any valued attribute makes the parser call
  // setXmlVersion(Number(version) || 1): `version` absent (or empty) resets
  // to 1.0. Values are trimmed first (trimValues), and only 1.1 stays 1.1.
  return (Number((declared ?? '').trim()) || 1.0) === 1.1 ? 1.1 : 1.0;
}

function applyPiVersion(state, content) {
  const version = piVersion(content);
  if (version !== null) state.version = version;
}

function isNameStart(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 58;
}

/**
 * The XML version in effect at `offset`.
 *
 * The parser applies a PI's version AS IT ENCOUNTERS IT, flushing the text
 * before it first — so a PI after a provision cannot change how that
 * provision was decoded, and one document-wide "final" version is wrong.
 * Comments, CDATA and tags are consumed wholesale (a `<?` inside them is
 * not a PI), attributes are read positionally, and a PI that straddles
 * `offset` has not been read yet at that point.
 */
/**
 * Pre-scan all processing instructions that set the XML version across `xml`
 * once, returning `{ end, version }` entries in ascending document order.
 * Querying `versionFromTimeline(timeline, offset)` matches `versionAt(xml, offset)`
 * identically while avoiding O(M * N) full-document rescans when `summarizeTitle`
 * inspects tens of thousands of elements in a large title (e.g. Title 7 / 40).
 */
export function buildVersionTimeline(xml) {
  const timeline = [];
  let i = 0;
  while (i < xml.length) {
    const code = xml.charCodeAt(i);
    if (code !== 60 /* < */) {
      i += 1;
      continue;
    }
    if (xml.startsWith('<!--', i)) {
      const end = xml.indexOf('-->', i + 4);
      i = end === -1 ? xml.length : end + 3;
      continue;
    }
    if (xml.charCodeAt(i + 1) === 33 && xml.charCodeAt(i + 2) === 91) {
      const end = xml.indexOf(']]>', i);
      i = end === -1 ? xml.length : end + 3;
      continue;
    }
    if (xml.charCodeAt(i + 1) === 63 /* ? */) {
      const end = xml.indexOf('?>', i + 2);
      if (end === -1) break;
      const declared = piVersion(xml.slice(i + 2, end));
      if (declared !== null) timeline.push({ end: end + 2, version: declared });
      i = end + 2;
      continue;
    }
    i = findTagEnd(xml, i) + 1;
  }
  return timeline;
}

/** Resolve the XML version in effect at `offset` from a pre-scanned timeline. */
export function versionFromTimeline(timeline, offset) {
  let version = 1.0;
  for (const entry of timeline) {
    if (entry.end > offset) break;
    version = entry.version;
  }
  return version;
}

export function versionAt(xml, offset) {
  let version = 1.0;
  const limit = Math.min(offset, xml.length);
  let i = 0;
  while (i < limit) {
    const code = xml.charCodeAt(i);
    if (code !== 60 /* < */) {
      i += 1;
      continue;
    }
    if (xml.startsWith('<!--', i)) {
      const end = xml.indexOf('-->', i + 4);
      i = end === -1 ? xml.length : end + 3;
      continue;
    }
    if (xml.charCodeAt(i + 1) === 33 && xml.charCodeAt(i + 2) === 91) {
      const end = xml.indexOf(']]>', i);
      i = end === -1 ? xml.length : end + 3;
      continue;
    }
    if (xml.charCodeAt(i + 1) === 63 /* ? */) {
      const end = xml.indexOf('?>', i + 2);
      if (end === -1 || end + 2 > limit) break; // not read yet at `offset`
      const declared = piVersion(xml.slice(i + 2, end));
      if (declared !== null) version = declared;
      i = end + 2;
      continue;
    }
    const next = xml.charCodeAt(i + 1);
    if (next === 47 /* / */ || isNameStart(next)) {
      i = findTagEnd(xml, i) + 1;
      continue;
    }
    i = findTagEnd(xml, i) + 1; // any other '<…>' is consumed as a tag too
  }
  return version;
}

/**
 * The document's declared XML version — the version in effect at its end.
 * Normalised exactly as the parser normalises it: any PI carrying a
 * `version` attribute sets it (not only `<?xml …?>`), `Number(v) || 1`
 * converts, and only 1.1 counts as 1.1 — `1.0`, `1.01`, `2.0` and garbage
 * all become 1.0. Use `versionAt` when the position matters.
 */
export function declaredXmlVersion(xml) {
  return versionAt(xml, xml.length);
}

/**
 * Which render granularity this class's text goes through — the probe must
 * decode at the same granularity or it disagrees with the index on any
 * reference that spans a run boundary.
 *
 * Mirrors `renderBlock`/`renderLabelled`/`renderTable` in src/core/xml.ts:
 * FP and EXTRACT always render per text node (renderLabelled →
 * renderBlocks); HD2, CITA, SECAUTH and table cells always render as one
 * string; NOTE, EDNOTE, GPH and FORMULA follow renderBlock's fallthrough —
 * no element children, or own text with inline-only children, renders
 * joined, anything else descends and renders per node.
 */
/**
 * Whether renderBlock returns this element as ONE assembled string. The
 * case-sensitive shortcuts (P/SECAUTH/CITA/HD2/HEAD) always do; every other
 * tag — any case — does when it has no element children, or own text with
 * only inline children (the fallthrough below those shortcuts). Reusing
 * blockScope's computation keeps the two decisions identical by construction.
 */
function rendersAssembled(name, inner) {
  if (ALWAYS_JOINED.has(name) || name === 'P' || name === 'HEAD') return true;
  const segments = scanTopLevel(inner);
  const elements = segments.filter((segment) => segment.kind === 'element');
  if (elements.length === 0) return true;
  const hasOwnText = segments.some(
    (segment) =>
      (segment.kind === 'text' || segment.kind === 'cdata') && segment.value.trim().length > 0,
  );
  return (
    hasOwnText &&
    elements.every(
      (element) =>
        !BLOCK_TAGS.has(element.name) &&
        !hasElementChild(inner.slice(element.contentStart, element.contentEnd)),
    )
  );
}

function blockScope(tag, inner) {
  if (ALWAYS_NODE.has(tag)) return 'node';
  if (ALWAYS_TABLE.has(tag)) return 'table';
  if (ALWAYS_JOINED.has(tag)) return 'joined';
  const segments = scanTopLevel(inner);
  const elements = segments.filter((segment) => segment.kind === 'element');
  if (elements.length === 0) return 'joined';
  // CDATA counts: the parser folds it into the node's own text, so
  // `hasOwnText` (src/core/xml.ts) sees it too.
  const hasOwnText = segments.some(
    (segment) =>
      (segment.kind === 'text' || segment.kind === 'cdata') && segment.value.trim().length > 0,
  );
  if (
    hasOwnText &&
    elements.every(
      (element) =>
        !BLOCK_TAGS.has(element.name) &&
        !hasElementChild(inner.slice(element.contentStart, element.contentEnd)),
    )
  ) {
    return 'joined';
  }
  return 'node';
}

/**
 * Turn an element's raw inner XML into the text the index will hold.
 *
 * Constructs behave as the parser's do: tags contribute nothing, comments
 * and PIs are dropped, CDATA is copied verbatim, and text runs are decoded
 * per run — unless this class renders joined, in which case the runs are
 * assembled first and `decodeNumericEntities` runs once over the whole
 * string, exactly as the runtime's single post-parse pass does.
 *
 * `xmlVersion` is the document's declared version (1.0 by default); it
 * matters only to stage 0, whose C0 rule is version-gated the way the
 * parser's `_classifyNCR` gates it.
 */
/**
 * Elements that get their OWN block from `renderSpecialBlock`
 * (src/core/xml.ts): a "Footnote:"/"Extract:" label is emitted between the
 * surrounding text, so a fragment spanning one can never appear in the
 * indexed text — at any depth, because the label is emitted at any depth.
 */
const LABELLED_ELEMENTS = new Set(['FP', 'EXTRACT']);

/**
 * How one render scope decodes and splits:
 *
 * - `stage2: 'per-text'` — renderBlocks runs `collapseWhitespace` (and so
 *   `decodeNumericEntities`) over EACH text node; `'per-run'` — renderBlock
 *   assembles the whole string first and runs it ONCE. Decoding per child
 *   would rescan a reference the single pass never rescanned
 *   (`&#38;#65;` -> `&` + `#65;`, never `AB`).
 * - `perNode` — the per-node path emits a label for every `<FP>`/`<EXTRACT>`
 *   and a ` | ` between table cells; a joined path (`inlineText`) descends
 *   into them and emits neither.
 */
const NODE_RENDER = { perNode: true, stage2: 'per-text' };
/**
 * A top-level TFOOT: renderTable semantics — cells split at ' | ' and each
 * decoded once — without the per-node label splitting. (An independent
 * TFOOT renders concatenated in the index, where split cell fragments are
 * still contained; a TFOOT inside a TABLE gets the separators there.)
 */
const TABLE_RENDER = { perNode: false, stage2: 'per-run', splitCells: true, tableTop: true };
const JOINED_RENDER = { perNode: false, stage2: 'per-run' };

/**
 * The text an element contributes, as the SEQUENCE the renderer produces:
 * decoded text plus the insertions the renderer puts between runs — a
 * footnote/extract label, an image marker, a table cell's ` | `. A fragment
 * may not span an insertion: the characters the renderer emits there are
 * not in the fragment, so the joined string reads as lost content.
 */
/**
 * Apply, in document order, every PI inside content the renderer skips —
 * the parser tokenises skipped subtrees too, so their PIs set the version
 * even though their text never reaches the output.
 */
function applySkippedPIs(content, state, after) {
  for (const segment of scanTopLevel(content, after)) {
    if (segment.kind === 'pi') {
      applyPiVersion(state, segment.value);
    } else if (segment.kind === 'element') {
      applySkippedPIs(
        content.slice(segment.contentStart, segment.contentEnd),
        state,
        content.slice(segment.contentEnd),
      );
    }
  }
}

function extractItems(input, state, after, mode) {
  const segments = scanTopLevel(input, after);
  const items = [];
  for (const segment of segments) {
    if (segment.kind === 'pi') {
      applyPiVersion(state, segment.value);
      continue;
    }
    if (segment.kind === 'text') {
      // A TFOOT rendered by renderTable contributes only its rows: direct
      // text (and CDATA) outside a TR never reaches the index.
      if (mode.tableTop === true) continue;
      items.push({
        text:
          mode.stage2 === 'per-text'
            ? decodeXmlEntities(segment.value, state.version)
            : decodeParseStage(segment.value, state.version),
      });
      continue;
    }
    if (segment.kind === 'cdata') {
      if (mode.tableTop === true) continue; // as for direct text above
      // Never decoded AT parse; the numeric pass still runs over the folded
      // node afterwards (per text node, or once per assembled run).
      items.push({
        text: mode.stage2 === 'per-text' ? decodeNumericEntities(segment.value) : segment.value,
      });
      continue;
    }
    const child = input.slice(segment.contentStart, segment.contentEnd);
    const childAfter = input.slice(segment.contentEnd);
    if (segment.name === 'img' || (mode.perNode && LABELLED_ELEMENTS.has(segment.name))) {
      // The content is skipped for TEXT (a label/marker is inserted instead),
      // but the parser still tokenises it, so a PI inside it still sets the
      // version for whatever follows.
      applySkippedPIs(child, state, childAfter);
      items.push({ insert: true });
      continue;
    }
    if (mode.perNode && segment.name === 'TABLE') {
      // renderBlock('TABLE') -> renderTable: only rows are collected, in
      // table scope, however deeply the table sits.
      items.push(...extractItems(child, state, childAfter, TABLE_RENDER));
      continue;
    }
    if (mode.perNode && rendersAssembled(segment.name, child)) {
      // One assembled string, decoded once (renderBlock's direct return) —
      // recursing per text node would split references the runtime resolves.
      extractRuns(child, state, childAfter, 'joined').forEach((run, runIndex) => {
        if (runIndex > 0) items.push({ insert: true });
        items.push({ text: run });
      });
      continue;
    }
    if (segment.name === 'TR') {
      // renderTable joins cells with ' | ' and decodes each cell ONCE over
      // its assembled text (collapseWhitespace(inlineText(cell))). That
      // applies in a per-node render (NOTE holding a table, a TFOOT inside
      // one) — the branch must not be gated on perNode, or a TFOOT's cells
      // join with nothing between them. In a joined render (inlineText over
      // the whole run) the cells are merely assembled here and the single
      // top-level pass decodes across them, exactly as the runtime's does.
      const cells = scanTopLevel(child, childAfter).filter((cell) => cell.kind === 'element');
      // Split/decode per cell only where renderTable does: a per-node render
      // or a top-level TFOOT. A joined render (CITA/HD2/SECAUTH holding rows)
      // is ONE inlineText pass in the runtime — a reference straddling two
      // cells resolves there, so inserting between cells would invent a seam
      // the index does not have (`A&` + `#65;B` vs `AAB`).
      const perCell = mode.perNode || mode.splitCells === true;
      cells.forEach((cell, index) => {
        if (perCell && index > 0) items.push({ insert: true });
        const cellContent = child.slice(cell.contentStart, cell.contentEnd);
        const cellAfter = child.slice(cell.contentEnd);
        if (perCell) {
          extractRuns(cellContent, state, cellAfter, 'joined').forEach((run, runIndex) => {
            if (runIndex > 0) items.push({ insert: true });
            items.push({ text: run });
          });
        } else {
          items.push(...extractItems(cellContent, state, cellAfter, mode));
        }
      });
      continue;
    }
    if (
      mode.tableTop === true &&
      segment.name !== 'THEAD' &&
      segment.name !== 'TBODY' &&
      segment.name !== 'TFOOT'
    ) {
      // collectTableRows recurses only row groups; any other direct child
      // of a rendered TFOOT is dropped from the index (its PIs still apply).
      applySkippedPIs(child, state, childAfter);
      continue;
    }
    items.push(...extractItems(child, state, childAfter, mode));
  }
  return items;
}

/**
 * Tag names of the elements open at `offset`, outermost first — the
 * ancestors the renderer passed through to reach that point. Constructs are
 * skipped wholesale and tags consumed quote-aware, as elsewhere.
 */
function ancestorTags(block, offset) {
  return ancestorInfo(block, offset).stack;
}

/**
 * The ancestor walk plus whether a DIV8/DIV9 section frame was ever pushed
 * before `offset`. Tracking the pushed frame — rather than searching the
 * raw text for `<DIV8` — keeps DIV8 *mentions* inside comments, CDATA or
 * attribute values from looking like sections.
 */
function ancestorInfo(block, offset) {
  const stack = [];
  let sawSection = false;
  let i = 0;
  while (i < offset && i < block.length) {
    const lt = block.indexOf('<', i);
    if (lt === -1 || lt >= offset) break;
    const skip = skipConstruct(block, lt);
    if (skip !== -1) {
      i = skip;
      continue;
    }
    const name = /^<\/?([A-Za-z][\w-]*)/.exec(block.slice(lt, lt + 80));
    const end = findTagEnd(block, lt) + 1;
    if (name === null) {
      i = end;
      continue;
    }
    // Names are kept verbatim: the runtime's render dispatch compares tag
    // names case-sensitively (`tag === 'CITA'`), so a lowercase `<cita>`
    // ancestor does NOT take the joined branch.
    const tagName = name[1];
    if (block.charCodeAt(lt + 1) === 47 /* / */) {
      // The parser pops exactly one frame per close tag, whatever it names:
      // a mismatched </CITA> pops the TABLE frame and leaves CITA open.
      stack.pop();
    } else {
      // A section frame is seen on ANY DIV8/DIV9 open tag: a self-closing
      // one still creates an (empty) section in the runtime, and a lowercase
      // one still frames its content — walk keys sections off TYPE, not case.
      const upper = tagName.toUpperCase();
      if (upper === 'DIV8' || upper === 'DIV9') sawSection = true;
      if (block[end - 2] !== '/') stack.push(tagName);
    }
    i = end;
  }
  return { stack, sawSection };
}

/** Classes whose render assembles descendants into one inlineText string. */
const JOINED_ANCESTORS = new Set(['CITA', 'HD2', 'SECAUTH', 'P', 'HEAD']);

/**
 * Which render a TFOOT at `offset` went through, by its ancestors — the
 * outermost deciding ancestor wins, as in renderBlock's top-down walk:
 * a joined class (CITA/HD2/SECAUTH) before any TABLE assembles one run; a
 * TABLE renders it via renderTable; anything else (standalone, under
 * NOTE/FP/EXTRACT) falls to renderBlocks and renders per node.
 */
function tfootScope(block, offset, ancestors = ancestorTags(block, offset)) {
  const joinedAt = ancestors.findIndex((tag) => JOINED_ANCESTORS.has(tag));
  const tableAt = ancestors.indexOf('TABLE');
  if (joinedAt !== -1 && (tableAt === -1 || joinedAt < tableAt)) return 'joined';
  if (tableAt !== -1) {
    // collectTableRows recurses only THEAD/TBODY/TFOOT: anything else
    // between the TABLE and this TFOOT means the TFOOT is never collected
    // and contributes nothing to the index.
    const between = ancestors.slice(tableAt + 1);
    if (between.some((tag) => tag !== 'THEAD' && tag !== 'TBODY' && tag !== 'TFOOT')) {
      return 'dropped';
    }
    return 'table';
  }
  return 'node';
}

/** Fold items into the runs the renderer emits, breaking at each insertion. */
function foldRuns(items) {
  const runs = [];
  let buffer = '';
  for (const item of items) {
    if (item.insert === true) {
      if (buffer.length > 0) {
        runs.push(buffer);
        buffer = '';
      }
      continue;
    }
    buffer += item.text;
  }
  if (buffer.length > 0) runs.push(buffer);
  return runs;
}

/**
 * The runs an element's content renders to, one fragment each.
 *
 * `extractItems` does stages 0 and 1 per text run (what the parser does
 * while scanning) and stage 2 either per text node or, for a joined render,
 * once over each assembled run — which is the same single pass the runtime
 * makes, since an image marker (the only thing that splits a joined run)
 * contains no `&` for a reference to span.
 */
function extractRuns(input, state, after, scope) {
  const mode = scope === 'node' ? NODE_RENDER : scope === 'table' ? TABLE_RENDER : JOINED_RENDER;
  const runs = foldRuns(extractItems(input, state, after, mode));
  return mode.stage2 === 'per-run' ? runs.map((run) => decodeNumericEntities(run)) : runs;
}

/**
 * The `</tag>` that closes the element opened at `from`, counting nesting.
 * The FIRST close tag is the wrong one for `<FP>a<FP>b</FP>c</FP>`, where it
 * truncates the outer element to `a<FP>b` and yields a fragment the index
 * (which labels the inner footnote separately) does not contain.
 */
function findMatchingClose(block, tag, from, lower = block.toLowerCase()) {
  const name = tag.toLowerCase();
  const closeTag = `</${name}>`;
  let depth = 0;
  let i = from;
  while (i < block.length) {
    const lt = block.indexOf('<', i);
    if (lt === -1) return -1;
    if (lower.startsWith(closeTag, lt)) {
      if (depth === 0) return lt;
      depth -= 1;
      i = findTagEnd(block, lt) + 1;
      continue;
    }
    const skip = skipConstruct(block, lt);
    if (skip !== -1) {
      i = skip;
      continue;
    }
    const next = block.charCodeAt(lt + 1);
    if (next !== 47 /* / */ && !isNameStart(next)) {
      i = lt + 1; // a '<' in text, not markup
      continue;
    }
    const end = findTagEnd(block, lt);
    const boundary = block[lt + 1 + name.length];
    const sameName =
      next !== 47 &&
      lower.startsWith(name, lt + 1) &&
      (boundary === undefined ||
        boundary === ' ' ||
        boundary === '>' ||
        boundary === '\n' ||
        boundary === '\r' ||
        boundary === '\t');
    if (sameName && block[end - 1] !== '/') depth += 1;
    i = end + 1;
  }
  return -1;
}

/**
 * Stage 1: the five predefined names, once, case-sensitively.
 *
 * This mirrors the runtime's own first stage — fast-xml-parser resolves the
 * named entities while parsing — and the order matters: `&amp;#xA7;` has to
 * become `&#xA7;` here before stage 2 can see a numeric reference at all.
 * A single combined pass cannot do that (it consumes `&amp;` and stops), and
 * re-running the NUMERIC pass twice would break `&#38;#xA7;`, which the
 * runtime leaves as `&#xA7;`.
 */
function decodeNamedEntities(input) {
  return input.replace(/&(amp|lt|gt|quot|apos);/g, (_all, name) => NAMED_XML_ENTITIES[name]);
}

/**
 * The parser's `parseInt` codepoint extraction, behaviour for behaviour:
 * `#x`/`#X` select radix 16, everything else radix 10 — and `parseInt` skips
 * leading whitespace and stops at the first non-digit, so `# 1` is 1 and
 * `#0x41` is 0. Returns undefined for NaN / out-of-range, which the parser
 * leaves literal.
 */
function parseNcrCodePoint(token) {
  const second = token.charCodeAt(1);
  const cp =
    second === 0x78 /* x */ || second === 0x58 /* X */
      ? Number.parseInt(token.slice(2), 16)
      : Number.parseInt(token.slice(1), 10);
  if (Number.isNaN(cp) || cp < 0 || cp > 0x10ffff) return undefined;
  return cp;
}

/**
 * The set the parser REMOVES while parsing (its `_classifyNCR`, minimum
 * `remove`): U+0000, the XML 1.0 restricted C0 controls, and surrogate
 * halves — with the C0 rule **gated on the declared XML version** exactly
 * as `_classifyNCR` gates it: under XML 1.1 a C0 control written as an NCR
 * is allowed and stays literal. DEL/C1 and out-of-range are never in this
 * set — the parser leaves those literal, and so does the index.
 */
function parserRemoves(cp, xmlVersion = 1.0) {
  if (cp === 0) return true;
  if (cp >= 0xd800 && cp <= 0xdfff) return true;
  // Only XML 1.1 lifts the rule: the decoder normalises every other
  // declared value (1.01, 2.0, garbage) down to 1.0 before it checks.
  if (xmlVersion === 1.1) return false;
  return cp >= 0x01 && cp <= 0x1f && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d;
}

/**
 * Stage 0: drop the prohibited RAW references — a faithful port of the
 * decoder's own scan loop (`@nodable/entities` `decode()`), which is what
 * decides removal while parsing.
 *
 * Three properties of that loop matter and are all reproduced here:
 *
 *  1. It looks for `;` inside a **32-character window** (`(j - i) <= 32`).
 *     A longer reference is never a token at all, so it stays literal —
 *     including well-formed long ones like `&#000…001;`.
 *  2. When no `;` is found in that window it treats the `&` as literal and
 *     advances **past the `&` only**, so a later `&…;` in the same text is
 *     still scanned. A single regex from the first `&` to the first `;`
 *     would swallow a prohibited reference sitting behind a bare `&`
 *     (`A & B &#0;`) and silently keep it.
 *  3. It only ever removes a `#`-token whose code point is prohibited
 *     (`_classifyNCR` → `remove`); everything else advances past the `&`
 *     and is left for stage 1 (names) and stage 2 (valid numeric).
 *
 * This must run BEFORE the named stage so it still sees the source text:
 * `&amp;#0;` is not a raw `&#0;` until stage 1 materializes one, and the
 * runtime then keeps that materialized reference literal.
 */
function dropProhibitedRawNcrs(input, xmlVersion = 1.0) {
  if (!input.includes('&#')) return input;
  let out = '';
  let last = 0; // start of the next unprocessed literal chunk
  let i = 0;
  const len = input.length;
  while (i < len) {
    if (input.charCodeAt(i) !== 38 /* '&' */) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < len && input.charCodeAt(j) !== 59 /* ';' */ && j - i <= 32) j += 1;
    if (j >= len || input.charCodeAt(j) !== 59) {
      i += 1; // no ';' in the window: the '&' is literal, rescan after it
      continue;
    }
    const token = input.slice(i + 1, j);
    if (token.length > 0 && token.charCodeAt(0) === 35 /* '#' */) {
      const cp = parseNcrCodePoint(token);
      if (cp !== undefined && parserRemoves(cp, xmlVersion)) {
        out += input.slice(last, i);
        last = j + 1; // drop '&token;' entirely
        i = j + 1;
        continue;
      }
    }
    i += 1; // not a removable numeric ref: advance past the '&' only
  }
  return out + input.slice(last);
}

/**
 * Stage 2: numeric references, once, after the names are resolved.
 *
 * This mirrors `decodeNumericEntities` in src/core/xml.ts line for line:
 * decode a valid scalar, and otherwise RETURN THE REFERENCE UNCHANGED —
 * this stage never drops anything. The dropping is stage 0's job (the
 * parser's); a prohibited reference still present here was materialized by
 * stage 1 and the index holds it as literal text, so dropping it would
 * report a lost provision that was never lost. Keeping out-of-range values
 * literal is also what stops String.fromCodePoint throwing RangeError on a
 * crafted `&#999999999;`.
 */
function decodeNumericEntities(input) {
  if (!input.includes('&#')) return input;
  return input.replace(
    // Case matters, and src/core/xml.ts NUMERIC_ENTITY_RE is the standard:
    // a LOWERCASE `x` before the hex digits, hex digits in either case. A /i
    // flag would decode `&#XA7;`, which the index keeps literal.
    /&(?:#(\d+)|#x([0-9a-fA-F]+));/g,
    (match, dec, hex) => {
      const code = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
      if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return match;
      if (code >= 0xd800 && code <= 0xdfff) return match;
      if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return match;
      if (code >= 0x7f && code <= 0x9f) return match;
      return String.fromCodePoint(code);
    },
  );
}

/**
 * Stages 0 + 1: what the parser does DURING its scan — remove prohibited
 * raw references, then resolve the named entities, once each. Numeric
 * references stay literal here; stage 2 decodes them afterwards, which is
 * why a joined render calls it once over the assembled string.
 */
function decodeParseStage(input, xmlVersion = 1.0) {
  return decodeNamedEntities(dropProhibitedRawNcrs(input, xmlVersion));
}

/** Stages 0 + 1 + 2 in order — the full pipeline for a single text run. */
function decodeXmlEntities(input, xmlVersion = 1.0) {
  return decodeNumericEntities(decodeParseStage(input, xmlVersion));
}

/**
 * Element name -> the text it contains, with tags stripped and whitespace collapsed.
 *
 * Limitation (stated in the inventory): this extracts text nested directly
 * under the element. A construct that wraps its text in non-standard nested
 * markup yields NO fragment, so the provision is not part of the survival
 * comparison — the "provisions" figure is therefore a floor for such classes
 * (the "occurrences" figure still counts every element in the document).
 */
/**
 * Spans the open-tag pattern must not match inside: comments, CDATA and PIs
 * (their content is not tokenised as elements), and whole tags (an `<FP`
 * inside another tag's quoted attribute is attribute text, not an element).
 * A match at a tag span's own start is that element itself and is allowed.
 */
function constructSpans(block) {
  const spans = [];
  let i = 0;
  while (i < block.length) {
    const lt = block.indexOf('<', i);
    if (lt === -1) break;
    if (block.startsWith('<!--', lt)) {
      const end = block.indexOf('-->', lt + 4);
      const stop = end === -1 ? block.length : end + 3;
      spans.push({ start: lt, end: stop });
      i = stop;
      continue;
    }
    if (block.charCodeAt(lt + 1) === 33 && block.charCodeAt(lt + 2) === 91) {
      const end = block.indexOf(']]>', lt);
      const stop = end === -1 ? block.length : end + 3;
      spans.push({ start: lt, end: stop });
      i = stop;
      continue;
    }
    if (block.charCodeAt(lt + 1) === 63 /* ? */) {
      const end = block.indexOf('?>', lt + 2);
      const stop = end === -1 ? block.length : end + 2;
      spans.push({ start: lt, end: stop });
      i = stop;
      continue;
    }
    const next = block.charCodeAt(lt + 1);
    if (next === 47 /* / */ || isNameStart(next)) {
      const stop = findTagEnd(block, lt) + 1;
      spans.push({ start: lt, end: Math.max(stop, lt + 1) });
      i = stop;
      continue;
    }
    i = lt + 1;
  }
  return spans;
}

export function elementText(block, tag, options = {}) {
  const out = [];
  const pattern = ELEMENT_PATTERNS[tag];
  if (pattern === undefined) return out;
  pattern.lastIndex = 0;
  // The close tag is found case-insensitively and NESTING-AWARE (the pattern
  // only finds the open tag), and the open tag's end is found quote-aware, so
  // `>` inside an attribute value does not truncate the capture.
  const closeTag = `</${tag.toLowerCase()}>`;
  const versionFor = (offset) =>
    typeof options.versionAt === 'function'
      ? options.versionAt(offset)
      : (options.xmlVersion ?? 1.0);
  let match = pattern.exec(block);
  if (match === null) return out;
  const spans = constructSpans(block);
  const lowerBlock = block.toLowerCase();
  for (; match !== null; match = pattern.exec(block)) {
    // Inside a comment, CDATA, PI or another tag this `<FP` is not an
    // element the parser produces — tokenising the raw block would invent
    // a fragment from content the index never holds as that element.
    if (spans.some((span) => match.index > span.start && match.index < span.end)) continue;
    const openEnd = findTagEnd(block, match.index);
    if (block[openEnd] !== '>') continue; // unterminated open tag
    const innerStart = openEnd + 1;
    const closeStart = findMatchingClose(block, tag, innerStart, lowerBlock);
    if (closeStart === -1) continue; // no matching close tag
    const inner = block.slice(innerStart, closeStart);
    // The version in effect where THIS element starts: a PI between two
    // provisions applies to the later one only.
    const state = { version: versionFor(innerStart) };
    const info = ancestorInfo(block, match.index);
    const ancestors = info.stack;
    // Stray close tags pop the parser's frames one by one; once the DIV8/DIV9
    // section frame itself is popped, later elements sit outside every
    // section and the index never receives them. (Fragment-only blocks in
    // tests never open a DIV, so this only fires on real section blocks.)
    if (
      info.sawSection &&
      !ancestors.some((t) => {
        const upper = t.toUpperCase();
        return upper === 'DIV8' || upper === 'DIV9';
      })
    ) {
      continue;
    }
    const scope = ALWAYS_TABLE.has(tag)
      ? tfootScope(block, match.index, ancestors)
      : blockScope(tag, inner);
    if (scope === 'dropped') continue; // never collected: no fragment exists
    for (const run of extractRuns(inner, state, block.slice(closeStart), scope)) {
      const text = run.replace(/\s+/g, ' ').trim();
      if (text.length > 0) out.push(text);
    }
    // Consume through the close tag, as the old lazy pattern did, so a
    // nested element of the same name is not matched a second time.
    pattern.lastIndex = closeStart + closeTag.length;
  }
  return out;
}

/**
 * Count every exact tag name in `xml` in a single pass so `summarizeTitle`
 * does not rescan multi-megabyte documents once per construct class.
 */
function countAllTags(xml) {
  const counts = new Map();
  for (const match of xml.matchAll(/<([A-Za-z][\w-]*)(?=\s|>)[^>]*>/g)) {
    const name = match[1];
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

/**
 * Per-class accounting for one title document: a provision is intact when
 * EVERY fragment of a class survives the parser, partial when some
 * survive, and lost when none do. Pure over (xml, parsed sections) so
 * `--title all` orchestration is testable offline with synthetic
 * documents and fake section lists.
 */
export function summarizeTitle(xml, sections) {
  const byCitationFlat = new Map(
    sections.map((section) => [section.citation, section.text.replace(/\s+/g, '')]),
  );
  const tagCounts = countAllTags(xml);
  const blocks = splitBlocks(xml);
  const timeline = buildVersionTimeline(xml);
  const rows = [];
  for (const entry of CLASSES) {
    let occurrences = 0;
    let provisions = 0;
    let intact = 0;
    let partial = 0;
    let lost = 0;
    for (const entryTag of entry.tags) occurrences += tagCounts.get(entryTag) ?? 0;

    // Sections AND appendices both carry these constructs (source credits,
    // authority notes, sub-headings and images all appear in appendices);
    // scan DIV8 and DIV9, closing each block on its OWN tag.
    for (const { citation, start, block } of blocks) {
      // An image has no inner text: the thing to survive is the marker the
      // parser emits in its place. EXACT tag name here too: a plain
      // "contains <img" test would also fire on a sibling like "<img-1>".
      const fragments =
        entry.key === 'IMG'
          ? /<img(?=\s|>)[^>]*>/.test(block)
            ? ['[image content not included:']
            : []
          : entry.tags.flatMap((tag) =>
              elementText(block, tag, {
                versionAt: (offset) => versionFromTimeline(timeline, start + offset),
              }),
            );
      if (fragments.length === 0) continue;
      provisions += 1;

      const flat = byCitationFlat.get(citation);
      if (flat === undefined) {
        lost += 1;
        continue;
      }
      // Compare with ALL whitespace removed: the parser concatenates inline
      // elements without inserting a space, while the probe strips tags to a
      // space — so a whitespace-sensitive comparison would report false
      // losses for any construct with inline markup inside it.
      const kept = fragments.filter((text) => flat.includes(text.replace(/\s+/g, ''))).length;
      if (kept === fragments.length) intact += 1;
      else if (kept > 0) partial += 1;
      else lost += 1;
    }

    rows.push({ class: entry.label, occurrences, provisions, intact, partial, lost });
  }

  // Mid-token splits: a blank line whose two sides are both word/bracket
  // characters — the inventory's detection method for the inline-element
  // rendering gap (G1). This is a PROXY: it also flags legitimate block
  // boundaries (a paragraph ending, a table row, two sibling <FP-1> list
  // items), so a non-zero count means "inspect these", not "N defects".
  const splitProvisions = sections.filter((section) => {
    const parts = section.text.split('\n\n');
    for (let i = 1; i < parts.length; i += 1) {
      const before = parts[i - 1];
      const after = parts[i];
      if (before.length === 0 || after.length === 0) continue;
      // A label block ("Footnote:", "Extract:") is a deliberate separator,
      // not a split phrase: the boundary BEFORE it is prose-then-label, so
      // skip it. (The label is the `after` side of that boundary — the
      // earlier form checked the `before` side and never fired.)
      if (after === 'Footnote:' || after === 'Extract:') continue;
      const left = before[before.length - 1];
      const right = after[0];
      // Both sides must look like the middle of a word or a bracket group.
      const opensWord = (character) =>
        /[A-Za-z0-9]/.test(character) || character === '(' || character === '[';
      const closesWord = (character) =>
        /[A-Za-z0-9]/.test(character) || character === ')' || character === ']';
      if (opensWord(left) && closesWord(right)) return true;
    }
    return false;
  });

  return {
    rows,
    provisions: sections.length,
    appendices: sections.filter((s) => s.kind === 'appendix').length,
    splitProvisions: splitProvisions.length,
    numericEntities: [...xml.matchAll(/&#(?:x[0-9a-fA-F]+|[0-9]+);/g)].length,
    namedEntities: [...xml.matchAll(/&[a-z]+;/gi)].length,
  };
}

/**
 * Probe a planned title list sequentially (`fetchTitle` injected, so tests
 * run offline on fakes). One title's failure — fetch, parse, or a missing
 * issue date — is recorded and reported, never fatal to the run: the
 * caller exits non-zero when `failures` is non-empty.
 */
export async function runProbeTitles({ titles, dates, fetchTitle, log }) {
  const results = [];
  for (const title of titles) {
    const issueDate = dates.get(title) ?? null;
    if (issueDate === null) {
      const error = `no issue date known for title ${title}`;
      results.push({ title, status: 'failed', error });
      log(`title ${title}: FAILED — ${error}`);
      continue;
    }
    try {
      const doc = await fetchTitle(title, issueDate);
      const summary = summarizeTitle(doc.xml, doc.sections);
      const sha256 = createHash('sha256').update(doc.buffer).digest('hex');
      results.push({
        title,
        status: 'ok',
        provisions: summary.provisions,
        appendices: summary.appendices,
        bytes: doc.buffer.length,
        sha256,
      });
      log(
        `title ${title}: ok — ${summary.provisions} provision(s), ${summary.appendices} appendices, ${doc.buffer.length} bytes, sha256 ${sha256}`,
      );
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).split('\n')[0];
      results.push({ title, status: 'failed', error: message });
      log(`title ${title}: FAILED — ${message}`);
    }
  }
  return { results, failures: results.filter((r) => r.status === 'failed').map((r) => r.title) };
}

async function main() {
  // Imported lazily: the parser is a BUILD artifact, and this module is also
  // imported by the pattern test — which must not need a build to run.
  const { parseTitleXml } = await import('../dist/core/xml.js');
  const { issueDate: requested, title } = parseProbeArgs(process.argv.slice(2));
  if (title === 'all') {
    const plan = planProbeTitles('all', await fetchTitleCatalog(), requested);
    console.log('corpus fidelity probe — all titles');
    console.log(
      `  titles        ${plan.titles.length} active (${plan.reserved.length} reserved skipped: ${plan.reserved.join(', ') || 'none'})`,
    );
    if (requested !== undefined) {
      console.log(`  issue date    ${requested} (requested for every title)`);
    }
    const { results, failures } = await runProbeTitles({
      titles: plan.titles,
      dates: plan.dates,
      fetchTitle: async (oneTitle, oneDate) => {
        const buffer = await fetchWithEncoding(
          titleXmlUrl(oneDate, oneTitle),
          'application/xml, text/xml;q=0.9, */*;q=0.1',
        );
        const xml = buffer.toString('utf8');
        return { buffer, xml, sections: parseTitleXml(xml) };
      },
      log: (line) => console.log(`  ${line}`),
    });
    console.log('');
    console.log(
      `summary       ${results.length} probed, ${results.length - failures.length} ok, ${failures.length} failed${failures.length > 0 ? ` (titles: ${failures.join(', ')})` : ''}`,
    );
    if (failures.length > 0) process.exitCode = 1;
    return;
  }
  const issueDate = requested ?? (await resolveIssueDate(title));
  const url = titleXmlUrl(issueDate, title);
  const buffer = await fetchWithEncoding(url, 'application/xml, text/xml;q=0.9, */*;q=0.1');
  const xml = buffer.toString('utf8');
  const sha256 = createHash('sha256').update(buffer).digest('hex');

  const sections = parseTitleXml(xml);

  // The XML version is resolved per element below (versionAt): stage 0's
  // C0 rule is gated on the version in effect where each element was decoded,
  // exactly as the parser applies it (XML 1.1 allows a C0 control written as
  // an NCR, XML 1.0 does not) — one document-wide value would be wrong for
  // any provision a version PI separates from the prolog.
  // Per-class accounting, all at PROVISION level so the columns compare:
  // a provision is intact when EVERY fragment of that class survives the
  // parser, partial when some survive, and lost when none do.
  const summary = summarizeTitle(xml, sections);
  const rows = summary.rows;
  console.log('corpus fidelity probe');
  console.log(`  document      ${url}`);
  console.log(`  issue date    ${issueDate}`);
  console.log(`  bytes         ${buffer.length}`);
  console.log(`  sha256        ${sha256}`);
  console.log(
    `  provisions    ${sections.length} (${sections.filter((s) => s.kind === 'appendix').length} appendices)`,
  );
  console.log('');
  console.log('class                          occurrences  provisions    intact  partial    lost');
  for (const row of rows) {
    console.log(
      `${row.class.padEnd(30)} ${String(row.occurrences).padStart(11)} ${String(row.provisions).padStart(11)} ${String(row.intact).padStart(8)} ${String(row.partial).padStart(9)} ${String(row.lost).padStart(6)}`,
    );
  }
  console.log('');
  console.log("intact = the provision keeps ALL of this construct's text;");
  console.log('partial = some of it survives; lost = none of it does.');
  console.log('');
  console.log(`numeric entities  ${summary.numericEntities}`);
  console.log(`named entities    ${summary.namedEntities}`);
  console.log(
    `mid-token splits  ${summary.splitProvisions} provision(s) flagged (proxy — includes legitimate block boundaries)`,
  );
  console.log('');
  console.log('note: a preserved construct is not necessarily LABELLED or ANCHORED in the');
  console.log('output — see docs/research/corpus-fidelity-2026-10-20.md for that assessment.');
}

/**
 * True when this file is the process entry point (the repo's `isMainModule`
 * convention, as in `src/cli.ts`). Importing the module — the pattern test
 * does — must not fetch the document or print a report.
 */
function isMainModule() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((error) => {
    console.error(`probe failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
