import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTitleXml } from '../src/core/xml.js';

/**
 * The corpus fidelity probe's element patterns must match the EXACT element
 * name — this file pins that, because getting it wrong produces a
 * measurement artifact that reads exactly like lost content.
 *
 * A word boundary after the tag name is NOT exact: a hyphen is a non-word
 * character, so `\b` sits between "FP" and the "-" of "<FP-1>" and the
 * pattern matches the LIST ITEM. The capture then runs from the list item to
 * the next `</FP>` close tag — a span that exists nowhere in the rendered
 * output — so the provision is reported as `lost` even though its footnote
 * text is present verbatim. That is how the 2026-10-20 inventory came to
 * claim that four provisions "LOSE their footnote text" (a measurement bug,
 * not a product defect; see docs/research/corpus-fidelity-2026-10-20.md).
 */

interface ProbeModule {
  ELEMENT_PATTERNS: Record<string, RegExp>;
  elementText: (
    block: string,
    tag: string,
    options?: { xmlVersion?: number; versionAt?: (offset: number) => number },
  ) => string[];
  declaredXmlVersion: (xml: string) => number;
  buildVersionTimeline: (xml: string) => Array<{ end: number; version: number }>;
  versionFromTimeline: (
    timeline: ReadonlyArray<{ end: number; version: number }>,
    offset: number,
  ) => number;
  versionAt: (xml: string, offset: number) => number;
  fetchWithEncoding: (url: string, accept: string, timeoutMs?: number) => Promise<Uint8Array>;
  parseProbeArgs: (argv: string[]) => { issueDate: string | undefined; title: number | 'all' };
  planProbeTitles: (
    selection: number | 'all',
    catalog: Array<Record<string, unknown>>,
    requestedDate?: string,
  ) => { titles: number[]; reserved: number[]; dates: Map<number, string | null> };
  summarizeTitle: (
    xml: string,
    sections: Array<{ citation: string; kind: string; text: string }>,
  ) => {
    rows: Array<{
      class: string;
      occurrences: number;
      provisions: number;
      intact: number;
      partial: number;
      lost: number;
    }>;
    provisions: number;
    appendices: number;
    splitProvisions: number;
    numericEntities: number;
    namedEntities: number;
  };
  runProbeTitles: (options: {
    titles: readonly number[];
    dates: ReadonlyMap<number, string | null>;
    fetchTitle: (
      title: number,
      issueDate: string,
    ) => Promise<{
      buffer: Uint8Array;
      xml: string;
      sections: Array<{ citation: string; kind: string; text: string }>;
    }>;
    log: (line: string) => void;
  }) => Promise<{
    results: Array<{
      title: number;
      status: 'ok' | 'failed';
      provisions?: number;
      appendices?: number;
      bytes?: number;
      sha256?: string;
      error?: string;
    }>;
    failures: number[];
  }>;
  titleXmlUrl: (issueDate: string, title: number) => string;
  splitBlocks: (xml: string) => Array<{ citation: string; start: number; block: string }>;
}

// The probe is a plain .mjs tool with no type declarations, and this
// repository type-checks its tests. The specifier is therefore held in a
// variable: TypeScript then resolves nothing (so it does not demand
// declarations for the tool) and the tool's shape is stated by the
// interface above instead. Do NOT inline this back into a literal import.
const PROBE_SPECIFIER = '../tools/corpus-fidelity-probe.mjs';
const probe = (await import(PROBE_SPECIFIER)) as ProbeModule;
const {
  ELEMENT_PATTERNS,
  elementText,
  declaredXmlVersion,
  buildVersionTimeline,
  versionFromTimeline,
  versionAt,
  fetchWithEncoding,
  parseProbeArgs,
  titleXmlUrl,
  splitBlocks,
  planProbeTitles,
  summarizeTitle,
  runProbeTitles,
} = probe;

describe('corpus fidelity probe element patterns', () => {
  it('matches the exact tag, with and without attributes', () => {
    expect(elementText('<FP>Note text.</FP>', 'FP')).toEqual(['Note text.']);
    expect(elementText('<FP N="1">Note text.</FP>', 'FP')).toEqual(['Note text.']);
    expect(elementText('<NOTE N="1">Note text.</NOTE>', 'NOTE')).toEqual(['Note text.']);
  });

  it('does NOT match the hyphenated sibling <FP-1>', () => {
    expect(elementText('<FP-1>Under Secretary for Benefits</FP-1>', 'FP')).toEqual([]);
    expect(elementText('<FP-2>[70 FR 29616, June 12, 2005]</FP-2>', 'FP')).toEqual([]);
  });

  it('does not let a <FP-1> list item swallow the fragment span', () => {
    // The real shape of a signature block: one <FP> plus its <FP-1> list
    // items. The fragment must be the <FP> text alone — never a span that
    // runs across the list items, because such a span is in no output.
    const block =
      '<FP>The authority hereby delegated to employees of the positions ' +
      'designated in this paragraph may be redelegated.</FP>' +
      '<FP-1>Under Secretary for Benefits</FP-1>' +
      '<FP-1>Executive Director, Loan Guaranty Service</FP-1>';
    expect(elementText(block, 'FP')).toEqual([
      'The authority hereby delegated to employees of the positions designated in this paragraph may be redelegated.',
    ]);
  });

  it('extracts every <FP> and none of the list items from a mixed block', () => {
    const block =
      '<FP>First footnote.</FP><FP-1>Item one.</FP-1>' +
      '<FP>Second footnote.</FP><FP-2>Item two.</FP-2>';
    expect(elementText(block, 'FP')).toEqual(['First footnote.', 'Second footnote.']);
  });

  it('keeps every class pattern exact-tag', () => {
    for (const [tag, pattern] of Object.entries(ELEMENT_PATTERNS)) {
      const sibling = `<${tag}-1>sibling text</${tag}-1>`;
      pattern.lastIndex = 0;
      expect(pattern.test(sibling), `${tag} must not match <${tag}-1>`).toBe(false);
      pattern.lastIndex = 0;
      expect(pattern.test(`<${tag}>exact</${tag}>`), `${tag} must match <${tag}>`).toBe(true);
      pattern.lastIndex = 0;
      expect(pattern.test(`<${tag} N="1">exact</${tag}>`), `${tag} must match <${tag} …>`).toBe(
        true,
      );
    }
  });

  it('covers every construct class the probe inventories', () => {
    expect(Object.keys(ELEMENT_PATTERNS)).toEqual([
      'FP',
      'NOTE',
      'EDNOTE',
      'HD2',
      'EXTRACT',
      'CITA',
      'SECAUTH',
      'TFOOT',
      'GPH',
      'FORMULA',
    ]);
  });

  it('decodes XML entities in a single pass without double-unescaping', () => {
    expect(
      elementText(
        '<NOTE>&amp;lt;tag&amp;gt; &lt;ok&gt; &#65; &#x42; &quot;q&quot; &apos;a&apos;</NOTE>',
        'NOTE',
      ),
    ).toEqual(['&lt;tag&gt; <ok> A B "q" \'a\'']);
  });

  it('strips inline XML tags cleanly without leaving fragments', () => {
    expect(elementText('<FP>See <E T="03">section</E> <I>4.1</I>.</FP>', 'FP')).toEqual([
      'See section 4.1.',
    ]);
  });

  it('decodes numeric references the way the parser does, without ever throwing', () => {
    // Every class below is measured against parseTitleXml: a reference
    // decoded here but refused there — or dropped there — is reported as a
    // lost provision that was never lost.
    //
    // Reach the index as literal text (the parser passes them through and
    // the runtime decoder refuses them):
    expect(elementText('<FP>A&#999999999;B</FP>', 'FP')).toEqual(['A&#999999999;B']);
    expect(elementText('<FP>A&#xFFFFFF;B</FP>', 'FP')).toEqual(['A&#xFFFFFF;B']);
    expect(elementText('<FP>A&#x110000;B</FP>', 'FP')).toEqual(['A&#x110000;B']);
    expect(elementText('<FP>A&#x85;B</FP>', 'FP')).toEqual(['A&#x85;B']);
    expect(elementText('<FP>A&#x7F;B</FP>', 'FP')).toEqual(['A&#x7F;B']);
    // Dropped by the parser before the index is written:
    expect(elementText('<FP>A&#0;B</FP>', 'FP')).toEqual(['AB']);
    expect(elementText('<FP>A&#1;B</FP>', 'FP')).toEqual(['AB']);
    expect(elementText('<FP>A&#55296;B</FP>', 'FP')).toEqual(['AB']);
    // Valid scalar values decode, extremes included:
    expect(elementText('<FP>A&#9;B</FP>', 'FP')).toEqual(['A B']);
    expect(elementText('<FP>A&#x10FFFF;B</FP>', 'FP')).toEqual(['A\u{10FFFF}B']);
    // Case is significant, exactly as on the runtime side: a lowercase `x`
    // and the lowercase predefined names only. Decoding `&#XA7;` or
    // `&AMP;` here would produce a fragment the index does not hold —
    // reported as a lost provision. Hex DIGITS, though, are case-
    // insensitive on both sides (`&#xFF;` decodes in the runtime too).
    expect(elementText('<FP>A&#XA7;B</FP>', 'FP')).toEqual(['A&#XA7;B']);
    expect(elementText('<FP>A&AMP;B</FP>', 'FP')).toEqual(['A&AMP;B']);
    expect(elementText('<FP>A&#xFF;B</FP>', 'FP')).toEqual(['AÿB']);
    expect(elementText('<FP>A&#xa7;B</FP>', 'FP')).toEqual(['A§B']);
  });

  it('never throws on a crafted numeric reference', () => {
    // 400 digits: Number() is Infinity, and String.fromCodePoint rejects
    // every value outside 0..0x10FFFF — a RangeError here used to escape
    // a tool whose contract is to report a parse failure, not crash on one.
    const huge = `&#${'9'.repeat(400)};`;
    expect(elementText(`<FP>A${huge}B</FP>`, 'FP')).toEqual([`A${huge}B`]);
    expect(elementText('<FP>A&#55296;B</FP>', 'FP')).toEqual(['AB']);
  });

  it('decodes named entities before numeric ones, exactly as the runtime does', () => {
    // The runtime resolves names while parsing and THEN runs its numeric
    // decoder once over the result (src/core/xml.ts). Order is the whole
    // point, and both directions are pinned here:
    expect(elementText('<FP>A&amp;#xA7;B</FP>', 'FP')).toEqual(['A§B']);
    expect(elementText('<FP>A&amp;#60;B</FP>', 'FP')).toEqual(['A<B']);
    // ...while a numeric reference that is only ESCAPED must not be decoded
    // twice: the runtime's single numeric pass turns `&#38;` into `&` and
    // leaves `#xA7;` untouched, so the result stays `&#xA7;`. Re-running
    // the numeric pass would produce § here and diverge from the index.
    expect(elementText('<FP>A&#38;#xA7;B</FP>', 'FP')).toEqual(['A&#xA7;B']);
    // One named pass only: `&amp;amp;` resolves to `&amp;`, not to `&`.
    expect(elementText('<FP>A&amp;amp;B</FP>', 'FP')).toEqual(['A&amp;B']);
  });

  it('drops a prohibited RAW reference but keeps one the named stage materialized', () => {
    // Stage 0 (the parser's removal) sees the source text, so a raw `&#0;`
    // goes — but `&amp;#0;` is not a raw reference until stage 1 resolves
    // the name, and the runtime then KEEPS it literal: its
    // decodeNumericEntities returns `match` for a prohibited code point.
    // Dropping that would report a provision as lost while the index holds
    // its text.
    expect(elementText('<FP>A&amp;#0;B</FP>', 'FP')).toEqual(['A&#0;B']);
    expect(elementText('<FP>A&amp;#1;B</FP>', 'FP')).toEqual(['A&#1;B']);
    expect(elementText('<FP>A&amp;#x0;B</FP>', 'FP')).toEqual(['A&#x0;B']);
    expect(elementText('<FP>A&amp;#55296;B</FP>', 'FP')).toEqual(['A&#55296;B']);
    expect(elementText('<FP>A&#0;B</FP>', 'FP')).toEqual(['AB']);
    expect(elementText('<FP>A&#1;B</FP>', 'FP')).toEqual(['AB']);
    expect(elementText('<FP>A&#55296;B</FP>', 'FP')).toEqual(['AB']);
  });

  it('drops the NCR token forms the parser accepts', () => {
    // The parser parses a numeric reference with parseInt, so `#X` selects
    // radix 16, `# 1` skips leading whitespace and `#0x41` stops at the
    // `x` — each resolves to a prohibited code point and is removed. The
    // probe's own decoder (stage 2) deliberately does NOT match these forms,
    // so stage 0 has to, or the fragment will not exist in the index.
    expect(elementText('<FP>A&#X0;B</FP>', 'FP')).toEqual(['AB']);
    expect(elementText('<FP>A&#XD800;B</FP>', 'FP')).toEqual(['AB']);
    expect(elementText('<FP>A&# 1;B</FP>', 'FP')).toEqual(['AB']);
    expect(elementText('<FP>A&#0x41;B</FP>', 'FP')).toEqual(['AB']);
  });

  it('finds a prohibited reference behind a bare ampersand, as the decoder does', () => {
    // The decoder advances past a bare '&' and keeps scanning, so a
    // prohibited reference after it is still removed. A single regex from
    // the first '&' to the first ';' would swallow that reference and keep
    // it — reporting a provision as lost while the index dropped it.
    expect(elementText('<FP>A & B &#0;B</FP>', 'FP')).toEqual(['A & B B']);
    expect(elementText('<FP>A &foo&#0;B</FP>', 'FP')).toEqual(['A &fooB']);
    expect(elementText('<FP>A &amp&#0;B</FP>', 'FP')).toEqual(['A &ampB']);
    expect(elementText('<FP>A & B &#55296;B</FP>', 'FP')).toEqual(['A & B B']);
  });

  it('honours the decoder 32-character token window', () => {
    // No ';' within 32 characters of the '&' means the '&' is literal and
    // the reference is never a token — so it stays, prohibited or not,
    // well-formed or not. A token of exactly 32 characters is inside the
    // window and IS processed.
    const a31 = 'a'.repeat(31);
    const a30 = 'a'.repeat(30);
    const zeros37 = '0'.repeat(37);
    expect(elementText(`<FP>A&#1${a31};B</FP>`, 'FP')).toEqual([`A&#1${a31};B`]);
    expect(elementText(`<FP>A&#${zeros37}1;B</FP>`, 'FP')).toEqual([`A&#${zeros37}1;B`]);
    expect(elementText(`<FP>A&#1${a30};B</FP>`, 'FP')).toEqual(['AB']);
    expect(elementText(`<FP>A&#0${a30};B</FP>`, 'FP')).toEqual(['AB']);
  });

  it('keeps CDATA content literal, as the parser folds it into the text', () => {
    // CDATA is literal by definition: the parser copies it verbatim and
    // makes it its own text run, so `A<![CDATA[x]]>B` indexes as A, x, B —
    // erasing it (the old strip treated the whole construct as a tag)
    // reported a provision as lost while the index held every character.
    expect(elementText('<FP>A<![CDATA[x]]>B</FP>', 'FP')).toEqual(['AxB']);
    expect(elementText('<FP>A<![CDATA[&#0;]]>B</FP>', 'FP')).toEqual(['A&#0;B']);
    expect(elementText('<FP>A<![CDATA[&amp;]]>B</FP>', 'FP')).toEqual(['A&amp;B']);
    expect(elementText('<FP>A<![CDATA[]]>B</FP>', 'FP')).toEqual(['AB']);
  });

  it('decodes one text run at a time, never across a tag boundary', () => {
    // The parser decodes each contiguous run separately, so a reference cut
    // in half by markup is never a token for it: `A&#0<E/>;B` indexes as
    // `A&#0;B`. Strip-then-decode saw a whole `&#0;`, dropped it, and
    // reported the provision lost.
    expect(elementText('<FP>A&#0<E/>;B</FP>', 'FP')).toEqual(['A&#0;B']);
    expect(elementText('<FP>A&<E/>#0;B</FP>', 'FP')).toEqual(['A&#0;B']);
    expect(elementText('<FP>A&#x0<E/>;B</FP>', 'FP')).toEqual(['A&#x0;B']);
    // A complete reference after the tag is still resolved normally.
    expect(elementText('<FP>A<E/>B&#0;</FP>', 'FP')).toEqual(['AB']);
  });

  it("honours the document's declared XML version", () => {
    // XML 1.0: a C0 control written as an NCR is prohibited and removed.
    expect(elementText('<FP>A&#1;B</FP>', 'FP')).toEqual(['AB']);
    // XML 1.1 lifts exactly that rule, so the reference stays literal —
    // mirroring the parser's version-gated _classifyNCR.
    expect(elementText('<FP>A&#1;B</FP>', 'FP', { xmlVersion: 1.1 })).toEqual(['A&#1;B']);
    // Null and surrogate halves stay prohibited in BOTH versions, and a
    // valid reference decodes in both.
    expect(elementText('<FP>A&#0;B</FP>', 'FP', { xmlVersion: 1.1 })).toEqual(['AB']);
    expect(elementText('<FP>A&#55296;B</FP>', 'FP', { xmlVersion: 1.1 })).toEqual(['AB']);
    expect(elementText('<FP>A&#xA7;B</FP>', 'FP', { xmlVersion: 1.1 })).toEqual(['A§B']);
  });

  it('decodes at the granularity the class renders at', () => {
    // renderBlock joins CITA/P/SECAUTH/HD2/table cells into one string and
    // runs the numeric pass once over it; FP and EXTRACT render per text
    // node. A reference that spans a run boundary therefore resolves for
    // the joined class and stays literal for the per-node one — decoding at
    // the wrong granularity reports a provision lost on either side.
    expect(elementText('<CITA>A&<E/>#65;B</CITA>', 'CITA')).toEqual(['AAB']);
    expect(elementText('<NOTE>A<![CDATA[x&]]>#65;B</NOTE>', 'NOTE')).toEqual(['AxAB']);
    expect(elementText('<FP>A&<E/>#65;B</FP>', 'FP')).toEqual(['A&#65;B']);
    expect(elementText('<FP>A<![CDATA[x&]]>#65;B</FP>', 'FP')).toEqual(['Ax&#65;B']);
    // A block child forces renderBlock's per-node fallthrough even for NOTE.
    expect(elementText('<NOTE><P>p</P>A&#65;B</NOTE>', 'NOTE')).toEqual(['pAAB']);
  });

  it('reads the declared XML version the way the parser normalises it', () => {
    // Only 1.1 lifts the C0 rule; 1.01, 2.0 and garbage normalise to 1.0.
    expect(elementText('<FP>A&#1;B</FP>', 'FP', { xmlVersion: 1.01 })).toEqual(['AB']);
    expect(elementText('<FP>A&#1;B</FP>', 'FP', { xmlVersion: 2.0 })).toEqual(['AB']);
    expect(elementText('<FP>A&#1;B</FP>', 'FP', { xmlVersion: 1.1 })).toEqual(['A&#1;B']);
    // Any processing instruction carrying the attribute sets it, with spaces
    // allowed around '=', and a non-numeric value falls back to 1.0.
    expect(declaredXmlVersion('<?foo version = "1.1"?><x/>')).toBe(1.1);
    expect(declaredXmlVersion('<?xml version="1.01"?><x/>')).toBe(1.0);
    expect(declaredXmlVersion('<?xml version="garbage"?><x/>')).toBe(1.0);
    expect(declaredXmlVersion('<x/>')).toBe(1.0);
    // ...and through the document path, not just the option.
    const doc =
      '<?foo version = "1.1"?><DIV8 N="1.1" TYPE="SECTION"><HEAD>§ 1.1 T.</HEAD><FP>A&#1;B</FP></DIV8>';
    const [section] = parseTitleXml(doc);
    expect(section?.text).toContain('A&#1;B');
    expect(elementText('<FP>A&#1;B</FP>', 'FP', { xmlVersion: declaredXmlVersion(doc) })).toEqual([
      'A&#1;B',
    ]);
  });

  it('consumes comments, PIs and quoted attributes the way the parser does', () => {
    // A '>' inside a comment or a quoted attribute value is not the end of
    // the construct; the parser reads to '-->' / the closing quote.
    expect(elementText('<NOTE>A<!-- a > b -->B</NOTE>', 'NOTE')).toEqual(['AB']);
    expect(elementText('<NOTE>A<?pi x?>B</NOTE>', 'NOTE')).toEqual(['AB']);
    expect(elementText('<FP>A<E title="a>b">C</E>D</FP>', 'FP')).toEqual(['ACD']);
    // CDATA is matched case-insensitively, as the parser's `![` test is.
    expect(elementText('<FP>A<![cdata[x]]>B</FP>', 'FP')).toEqual(['AxB']);
    // A malformed marked section reproduces the parser's swapped-substring
    // window — including the character it reaches past the content for.
    expect(elementText('<FP>A<![x]]>B</FP>', 'FP')).toEqual(['A]]>B<B']);
  });

  it('runs stage 2 over CDATA content, as the post-parse pass does', () => {
    // CDATA is never decoded AT parse time, but the numeric pass still runs
    // over the folded node afterwards: &#65; decodes, a prohibited reference
    // stays literal, and a named one never decodes at all.
    expect(elementText('<FP>A<![CDATA[&#65;]]>B</FP>', 'FP')).toEqual(['AAB']);
    expect(elementText('<FP>A<![CDATA[&#0;]]>B</FP>', 'FP')).toEqual(['A&#0;B']);
    expect(elementText('<FP>A<![CDATA[&amp;]]>B</FP>', 'FP')).toEqual(['A&amp;B']);
    expect(elementText('<FP>A<![CDATA[x]]>B</FP>', 'FP')).toEqual(['AxB']);
  });

  it('produces fragments the indexed text actually contains', () => {
    // The probe calls a provision intact only when its fragment appears in
    // section.text (the flat.includes comparison in the tool). This pins
    // that contract for every numeric-reference class against the REAL
    // parser: a divergence here is exactly the false "lost" the probe
    // exists to avoid, and it is what the two tests above encode.
    const refs = [
      '&#999999999;',
      '&#xFFFFFF;',
      '&#x110000;',
      '&#x85;',
      '&#x7F;',
      '&#0;',
      '&#1;',
      '&#55296;',
      '&#9;',
      '&#xA;',
      '&#xD;',
      '&#xE000;',
      '&#x10FFFF;',
      '&#xA7;',
      '&#XA7;',
      '&AMP;',
      '&#xFF;',
      '&amp;#xA7;',
      '&amp;#60;',
      '&#38;#xA7;',
      '&amp;amp;',
      '&amp;#0;',
      '&amp;#55296;',
      '&#X0;',
      '&#XD800;',
      '&# 1;',
      '&#0x41;',
      '&foo&#0;',
      `&#1${'a'.repeat(31)};`,
      `&#${'0'.repeat(37)}1;`,
      `&#1${'a'.repeat(30)};`,
      '<![CDATA[x]]>',
      '<![CDATA[&#0;]]>',
      '&#0<E/>;',
    ];
    for (const ref of refs) {
      const [section] = parseTitleXml(
        `<DIV8 N="1.1" TYPE="SECTION"><HEAD>§ 1.1 T.</HEAD><FP>A${ref}B</FP></DIV8>`,
      );
      const indexed = (section?.text ?? '').replace(/\s+/g, '');
      const fragments = elementText(`<FP>A${ref}B</FP>`, 'FP');
      expect(fragments.length, `${ref} must yield probe text`).toBeGreaterThan(0);
      for (const fragment of fragments) {
        expect(indexed, `${ref}: probe fragment must appear in the indexed text`).toContain(
          fragment.replace(/\s+/g, ''),
        );
      }
    }
  });

  it('emits a closed element once, not once per ancestor', () => {
    // scanTopLevel must emit only DIRECT children: a deeper element belongs
    // to its parent's content slice and is re-scanned when that slice is
    // walked. Emitting it here as well duplicates it, and the probe's
    // fragment then contains characters the index never repeats.
    expect(elementText('<NOTE><P>text <E T="01">x</E> more</P></NOTE>', 'NOTE')).toEqual([
      'text x more',
    ]);
    expect(elementText('<CITA><E><F><G>x</G></F></E></CITA>', 'CITA')).toEqual(['x']);
    expect(elementText('<TFOOT><TR><TD>x</TD></TR></TFOOT>', 'TFOOT')).toEqual(['x']);
    expect(elementText('<FP>A<E><F>B</F></E>C</FP>', 'FP')).toEqual(['ABC']);
    // CDATA nested in a cell belongs to that cell's slice; emitting it here
    // as well yields it twice and the fragment no longer fits the index.
    expect(elementText('<TFOOT><TR><TD>A<![CDATA[&#65;]]>B</TD></TR></TFOOT>', 'TFOOT')).toEqual([
      'AAB',
    ]);
  });

  it('runs stage 2 once over a joined render, never per child', () => {
    // renderBlock assembles the string and runs decodeNumericEntities ONCE.
    // That pass turns &#38; into & and does NOT rescan the reference the
    // replacement forms, so `&#38;#65;` stays `&#65;` — decoding each child
    // first would manufacture `&#65;` and resolve it to `AB`.
    expect(elementText('<CITA><E>&#38;</E>#65;B</CITA>', 'CITA')).toEqual(['&#65;B']);
    expect(elementText('<NOTE>A<E>&#38;</E>#65;B</NOTE>', 'NOTE')).toEqual(['A&#65;B']);
    expect(elementText('<HD2><E>&#38;</E>#xA7;B</HD2>', 'HD2')).toEqual(['&#xA7;B']);
  });

  it('reads the XML version where the parser reads it', () => {
    // The parser applies a PI as it encounters it, flushing the text before
    // it first — so a PI after a provision cannot change how that provision
    // was decoded, and comments/CDATA hide a PI it never tokenises.
    expect(versionAt('<!-- <?foo version="1.1"?> --><x/>', 99)).toBe(1.0);
    expect(versionAt('<![CDATA[<?foo version="1.1"?>]]><x/>', 99)).toBe(1.0);
    // `x-version` is not `version`, and a value that merely contains
    // `version=` is not it either — attrsRegx reads attribute positions.
    expect(versionAt('<?foo x-version="1.1"?><x/>', 99)).toBe(1.0);
    expect(versionAt('<?foo note="version=\'1.1\'"?><x/>', 99)).toBe(1.0);
    // Last occurrence wins: the attributes map is assigned in order.
    expect(versionAt('<?foo version="1.0" version="1.1"?><x/>', 99)).toBe(1.1);
    expect(versionAt('<?foo version="1.1" version="1.0"?><x/>', 99)).toBe(1.0);
    // A PI straddling the position has not been read yet at that point.
    expect(versionAt('<x/><?foo version="1.1"?>', 3)).toBe(1.0);
    expect(versionAt('<x/><?foo version="1.1"?>', 99)).toBe(1.1);
    // ...and per provision through the document path, not document-wide.
    const doc =
      '<DIV8 N="1.1" TYPE="SECTION"><HEAD>§ 1.1 T.</HEAD>' +
      '<FP>A&#1;B</FP><?foo version="1.1"?><FP>C&#1;D</FP></DIV8>';
    const [section] = parseTitleXml(doc);
    expect(section?.text).toContain('AB'); // decoded under 1.0: &#1; dropped
    expect(section?.text).toContain('C&#1;D'); // kept under 1.1
    const first = doc.indexOf('<FP>');
    const second = doc.lastIndexOf('<FP>');
    expect(
      elementText('<FP>A&#1;B</FP>', 'FP', {
        versionAt: (offset) => versionAt(doc, first + offset),
      }),
    ).toEqual(['AB']);
    expect(
      elementText('<FP>C&#1;D</FP>', 'FP', {
        versionAt: (offset) => versionAt(doc, second + offset),
      }),
    ).toEqual(['C&#1;D']);
  });

  it('splits runs where the renderer inserts characters', () => {
    // A footnote/extract label, a table cell's ` | ` and an image marker are
    // emitted BETWEEN text runs, so no fragment may span one — at any depth,
    // because the insertion happens at any depth. A joined render descends
    // into a footnote and emits no label, so it must NOT split there.
    expect(elementText('<FP>a<FP>b</FP>c</FP>', 'FP')).toEqual(['a', 'c']);
    expect(elementText('<FP>a<E><FP>b</FP></E>c</FP>', 'FP')).toEqual(['a', 'c']);
    expect(elementText('<NOTE>a<FP>b</FP>c</NOTE>', 'NOTE')).toEqual(['a', 'c']);
    expect(elementText('<NOTE>a<EXTRACT>b</EXTRACT>c</NOTE>', 'NOTE')).toEqual(['a', 'c']);
    expect(
      elementText('<NOTE><TABLE><TR><TD>a</TD><TD>b</TD></TR></TABLE></NOTE>', 'NOTE'),
    ).toEqual(['a', 'b']);
    expect(elementText('<FP>a<img src="x"/>c</FP>', 'FP')).toEqual(['a', 'c']);
    // Controls: joined and plain-inline renders keep one contiguous run.
    expect(elementText('<CITA>a<FP>b</FP>c</CITA>', 'CITA')).toEqual(['abc']);
    expect(elementText('<FP>a<E>b</E>c</FP>', 'FP')).toEqual(['abc']);
    expect(elementText('<NOTE>a<E>b</E>c</NOTE>', 'NOTE')).toEqual(['abc']);
  });

  it('keeps every structure fragment contained in the indexed text', () => {
    const cases: Array<[string, string]> = [
      ['NOTE', '<P>text <E T="01">x</E> more</P>'],
      ['CITA', '<E>&#38;</E>#65;B'],
      ['NOTE', '<![CDATA[x&]]><E>#65;B</E>'],
      ['FP', 'a<FP>b</FP>c'],
      ['FP', 'a<E><FP>b</FP></E>c'],
      ['NOTE', 'a<FP>b</FP>c'],
      ['NOTE', '<TABLE><TR><TD>a</TD><TD>b</TD></TR></TABLE>'],
      ['NOTE', 't<TABLE><TR><TD>a</TD><TD>b</TD></TR></TABLE>u'],
      ['FP', 'a<img src="x"/>c'],
      ['CITA', 'a<img src="x"/>c'],
      ['CITA', 'a<FP>b</FP>c'],
      ['FP', 'a<E>b</E>c'],
    ];
    for (const [tag, inner] of cases) {
      const [section] = parseTitleXml(
        `<DIV8 N="1.1" TYPE="SECTION"><HEAD>§ 1.1 T.</HEAD><${tag}>${inner}</${tag}></DIV8>`,
      );
      const indexed = (section?.text ?? '').replace(/\s+/g, '');
      const fragments = elementText(`<${tag}>${inner}</${tag}>`, tag);
      expect(fragments.length, `${tag} ${inner} must yield probe text`).toBeGreaterThan(0);
      for (const fragment of fragments) {
        expect(indexed, `${tag} ${inner}: fragment must appear in the indexed text`).toContain(
          fragment.replace(/\s+/g, ''),
        );
      }
    }
  });
  it('consumes a "<" that starts no name the way the parser does', () => {
    // readTagExp eats everything to the next '>' whatever follows the '<',
    // so the bracketed text never reaches the index.
    expect(elementText('<FP>a < b</FP>', 'FP')).toEqual(['a']);
    expect(elementText('<FP>a<1>b</FP>', 'FP')).toEqual(['ab']);
    expect(elementText('<FP>a<!!x>b</FP>', 'FP')).toEqual(['ab']);
    expect(elementText('<NOTE><E><1/></E>x&#65;B</NOTE>', 'NOTE')).toEqual(['xAB']);
  });

  it('resets the version on a PI with valued attributes but no version', () => {
    // The parser calls setXmlVersion(Number(version) || 1) for any PI whose
    // tag expression yields valued attributes: `bar="x"` resets 1.1 to 1.0,
    // while a PI with no valued attributes never calls it and 1.1 stands.
    expect(versionAt('<?xml version="1.1"?><?foo bar="x"?><x/>', 999)).toBe(1.0);
    expect(versionAt('<?xml version="1.1"?><?foo?><x/>', 999)).toBe(1.1);
    expect(versionAt('<?xml version="1.1"?><?foo bar?><x/>', 999)).toBe(1.1);
    expect(versionAt('<?xml version="1.1"?><? x="1" ?><x/>', 999)).toBe(1.0);
    expect(versionAt('<?xml version="1.1"?><?foo version=""?><x/>', 999)).toBe(1.0);
    // No whitespace means no target split: `?version` is the attribute name
    // the parser reads, so the version is never set.
    expect(versionAt('<?version="1.1"?><x/>', 999)).toBe(1.0);
    expect(versionAt('<?xml version="1.1"?><?foo version="1.1"?><x/>', 999)).toBe(1.1);
  });

  it('matches table cells in a TFOOT and decodes each cell assembled', () => {
    // renderTable joins cells with ' | ' however the TFOOT is reached, and
    // decodes a cell once over its assembled text — a reference straddling
    // an inline element inside the cell resolves, `&#38;#65;` does not.
    expect(
      elementText(
        '<NOTE><TABLE><TFOOT><TR><TD>a</TD><TD>b</TD></TR></TFOOT></TABLE></NOTE>',
        'TFOOT',
      ),
    ).toEqual(['a', 'b']);
    expect(
      elementText('<NOTE><TABLE><TR><TD>A&<E/>#65;B</TD></TR></TABLE></NOTE>', 'NOTE'),
    ).toEqual(['AAB']);
    expect(elementText('<NOTE><TABLE><TR><TD>&#38;#65;B</TD></TR></TABLE></NOTE>', 'NOTE')).toEqual(
      ['&#65;B'],
    );
  });

  it('does not match an element name inside a construct or a tag', () => {
    // `<FP` inside a comment, a PI, CDATA or another tag's quoted attribute
    // is not an element the parser produces.
    expect(elementText('<!-- <FP>x</FP> --><FP>real</FP>', 'FP')).toEqual(['real']);
    expect(elementText('<?pi <FP>z</FP> ?><FP>real</FP>', 'FP')).toEqual(['real']);
    expect(elementText('<NOTE title="<FP>x</FP>">n</NOTE><FP>real</FP>', 'FP')).toEqual(['real']);
  });

  it('applies a PI inside skipped content to what follows', () => {
    // A footnote's content is skipped for text (its label is inserted), but
    // the parser still tokenises it — a version PI in there governs the
    // text after it.
    const doc =
      '<DIV8 N="1.1" TYPE="SECTION"><HEAD>§ 1.1 T.</HEAD>' +
      '<NOTE>a<FP><?foo version="1.1"?></FP>b&#1;c</NOTE></DIV8>';
    const [section] = parseTitleXml(doc);
    expect(section?.text).toContain('b&#1;c');
    const at = doc.indexOf('<NOTE>');
    expect(
      elementText('<NOTE>a<FP><?foo version="1.1"?></FP>b&#1;c</NOTE>', 'NOTE', {
        versionAt: (offset) => versionAt(doc, at + offset),
      }),
    ).toEqual(['a', 'b&#1;c']);
  });
  it('does not strip namespace prefixes from a PI version attribute', () => {
    // resolveNameSpace only strips a prefix when removeNSPrefix is set; it
    // defaults false and the runtime never sets it, so `x:version` is not
    // the `version` the parser looks up — the PI resets to 1.0 instead.
    expect(versionAt('<?xml version="1.0"?><?foo x:version="1.1"?><x/>', 999)).toBe(1.0);
    expect(versionAt('<?xml version="1.0"?><?foo xmlns:version="1.1"?><x/>', 999)).toBe(1.0);
    expect(versionAt('<?xml version="1.1"?><x/>', 999)).toBe(1.1);
  });

  it('assembles joined cells as one run, splitting only where a table renders', () => {
    // CITA/HD2 render via inlineText: one string, one decode pass — a
    // reference straddling two cells resolves. A top-level TFOOT and a
    // per-node table render cells with ' | ' between them instead.
    expect(elementText('<CITA><TR><TD>A&</TD><TD>#65;B</TD></TR></CITA>', 'CITA')).toEqual(['AAB']);
    expect(elementText('<HD2><TR><TD>A&</TD><TD>#65;B</TD></TR></HD2>', 'HD2')).toEqual(['AAB']);
    expect(elementText('<TFOOT><TR><TD>a</TD><TD>b</TD></TR></TFOOT>', 'TFOOT')).toEqual([
      'a',
      'b',
    ]);
  });
  it('scopes a TFOOT by the render its ancestors actually went through', () => {
    // Inside a joined class the runtime assembles one inlineText run, so a
    // reference straddling TFOOT cells resolves there; inside a TABLE it
    // renders as table rows; standalone it falls to renderBlocks (labels
    // inserted, cells per node). Direct text/children of an in-table TFOOT
    // outside any TR never reach the index at all.
    const straddle = '<TR><TD>A&</TD><TD>#65;B</TD></TR>';
    expect(elementText(`<CITA><TFOOT>${straddle}</TFOOT></CITA>`, 'TFOOT')).toEqual(['AAB']);
    expect(elementText(`<HD2><TFOOT>${straddle}</TFOOT></HD2>`, 'TFOOT')).toEqual(['AAB']);
    expect(elementText(`<CITA><TABLE><TFOOT>${straddle}</TFOOT></TABLE></CITA>`, 'TFOOT')).toEqual([
      'AAB',
    ]);
    expect(
      elementText(
        '<NOTE><TABLE><TFOOT><TR><TD>a</TD><TD>b</TD></TR></TFOOT></TABLE></NOTE>',
        'TFOOT',
      ),
    ).toEqual(['a', 'b']);
    expect(elementText('<TFOOT>b<FP>x</FP>c</TFOOT>', 'TFOOT')).toEqual(['b', 'c']);
    expect(elementText('<NOTE><TABLE><TFOOT>b</TFOOT></TABLE></NOTE>', 'TFOOT')).toEqual([]);
    expect(elementText('<NOTE><TABLE><TFOOT>b<FP>x</FP>c</TFOOT></TABLE></NOTE>', 'TFOOT')).toEqual(
      [],
    );
    expect(
      elementText('<NOTE><TABLE><TFOOT><E><TR><TD>a</TD></TR></E></TFOOT></TABLE></NOTE>', 'TFOOT'),
    ).toEqual([]);
  });
  it('keeps ancestor tag names verbatim and pops one frame per close', () => {
    // The runtime dispatch is case-sensitive, so a lowercase <cita> ancestor
    // does not take the joined branch; and the parser pops exactly one frame
    // per close tag, so a mismatched </CITA> leaves CITA open.
    const straddle = '<TR><TD>A&</TD><TD>#65;B</TD></TR>';
    expect(
      elementText('<cita><tfoot><tr><td>A&</td><td>#65;B</td></tr></tfoot></cita>', 'TFOOT'),
    ).toEqual(['A&#65;B']);
    expect(elementText(`<CITA><TABLE></CITA><TFOOT>${straddle}</TFOOT>`, 'TFOOT')).toEqual(['AAB']);
    // P and HEAD also return one assembled string from renderBlock.
    expect(elementText(`<P><TFOOT>${straddle}</TFOOT></P>`, 'TFOOT')).toEqual(['AAB']);
    expect(elementText(`<HEAD><TFOOT>${straddle}</TFOOT></HEAD>`, 'TFOOT')).toEqual(['AAB']);
  });

  it('collects nothing through a table when a non-row child intervenes', () => {
    // collectTableRows recurses only THEAD/TBODY/TFOOT, so a CITA between
    // TABLE and TFOOT means the TFOOT is never collected; and through the
    // NOTE tag the same table drops its direct text.
    const straddle = '<TR><TD>A&</TD><TD>#65;B</TD></TR>';
    expect(
      elementText(`<NOTE><TABLE><CITA><TFOOT>${straddle}</TFOOT></CITA></TABLE></NOTE>`, 'TFOOT'),
    ).toEqual([]);
    expect(elementText('<NOTE><TABLE><TFOOT>b</TFOOT></TABLE></NOTE>', 'NOTE')).toEqual([]);
    expect(elementText(`<NOTE><P><TFOOT>${straddle}</TFOOT></P></NOTE>`, 'NOTE')).toEqual(['AAB']);
  });
  it('assembles lowercase one-string segments by the fallthrough decision', () => {
    // renderBlock's own-text+inline fallthrough is case-agnostic: a
    // lowercase <p>/<cita>/<note> inside a per-node render still returns one
    // assembled string, so a straddling reference resolves there.
    expect(elementText('<NOTE><p>A&<E/>#65;B</p></NOTE>', 'NOTE')).toEqual(['AAB']);
    expect(elementText('<NOTE><cita>A&<E/>#65;B</cita></NOTE>', 'NOTE')).toEqual(['AAB']);
    expect(elementText('<NOTE><note>A&<E/>#65;B</note></NOTE>', 'NOTE')).toEqual(['AAB']);
    expect(elementText('<NOTE><p>ab</p></NOTE>', 'NOTE')).toEqual(['ab']);
  });

  it('yields nothing for elements after stray closes pop the section', () => {
    // Two unmatched closes pop the parser out of the DIV8 frame; what
    // follows is outside every section and never reaches the index.
    const blk = '<DIV8 N="1"><CITA></X></X><TFOOT><TR><TD>a</TD></TR></TFOOT>';
    expect(elementText(blk, 'TFOOT')).toEqual([]);
    expect(elementText('<DIV8 N="1"><NOTE>hello</NOTE>', 'NOTE')).toEqual(['hello']);
  });
  it('does not mistake DIV8 text inside a construct for a section', () => {
    // The popped-section guard tracks actually-pushed DIV8/DIV9 frames:
    // a `<DIV8` mentioned in a comment, CDATA or attribute value before the
    // element is not a section the stray closes could have popped.
    expect(elementText('<!-- <DIV8> --><FP>real</FP>', 'FP')).toEqual(['real']);
    expect(elementText('<![CDATA[<DIV8>]]><FP>real</FP>', 'FP')).toEqual(['real']);
    expect(elementText('<NOTE title="<DIV8>">n</NOTE><FP>real</FP>', 'FP')).toEqual(['real']);
  });
  it('counts self-closing and lowercase section frames as sections', () => {
    // A self-closing DIV8 still creates an (empty) section, so a sibling
    // after it is in no section; a lowercase div8 frames its content until
    // a stray close pops it, exactly as the uppercase form does.
    expect(elementText('<DIV8 N="1.1" TYPE="SECTION"/><FP>real</FP>', 'FP')).toEqual([]);
    expect(
      elementText('<div8 N="1.1" TYPE="SECTION"><HEAD>x</HEAD></X><FP>a</FP></div8>', 'FP'),
    ).toEqual([]);
    expect(
      elementText('<div8 N="1.1" TYPE="SECTION"><HEAD>x</HEAD><FP>a</FP></div8>', 'FP'),
    ).toEqual(['a']);
  });
  it('extracts graphic placeholders and formulas like the runtime renders them', () => {
    // GPH/FORMULA had CLASSES entries but no patterns, so elementText always
    // returned [] and main() skipped every such provision before counting —
    // occurrences rose while provisions stayed 0. They render through
    // renderBlock's generic fallthrough: assembled when inline, per node
    // when a block child intervenes.
    expect(elementText('<GPH>fig</GPH>', 'GPH')).toEqual(['fig']);
    expect(elementText('<GPH>a<E>b</E>c</GPH>', 'GPH')).toEqual(['abc']);
    expect(elementText('<GPH>A&<E/>#65;B</GPH>', 'GPH')).toEqual(['AAB']);
    expect(elementText('<GPH>A<![CDATA[&#65;]]>B</GPH>', 'GPH')).toEqual(['AAB']);
    expect(elementText('<FORMULA>x=1</FORMULA>', 'FORMULA')).toEqual(['x=1']);
    expect(elementText('<FORMULA>A&<E/>#65;B</FORMULA>', 'FORMULA')).toEqual(['AAB']);
    expect(elementText('<FORMULA><P>p</P>tail</FORMULA>', 'FORMULA')).toEqual(['ptail']);
    // Exact-tag rule applies to the new patterns too.
    expect(elementText('<GPH-1>sibling</GPH-1>', 'GPH')).toEqual([]);
    expect(elementText('<FORMULA-1>sibling</FORMULA-1>', 'FORMULA')).toEqual([]);
    // And every fragment is contained in the indexed text.
    const shapes: Array<[string, string]> = [
      ['GPH', 'a<E>b</E>c'],
      ['GPH', 'A&<E/>#65;B'],
      ['FORMULA', 'A&<E/>#65;B'],
      ['FORMULA', '<P>p</P>tail'],
    ];
    for (const [tag, inner] of shapes) {
      const [section] = parseTitleXml(
        `<DIV8 N="1.1" TYPE="SECTION"><HEAD>§ 1.1 T.</HEAD><${tag}>${inner}</${tag}></DIV8>`,
      );
      const indexed = (section?.text ?? '').replace(/\s+/g, '');
      for (const fragment of elementText(`<${tag}>${inner}</${tag}>`, tag)) {
        expect(indexed, `${tag} ${inner}: fragment must appear in the indexed text`).toContain(
          fragment.replace(/\s+/g, ''),
        );
      }
    }
  });
});
describe('corpus fidelity probe fetch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const bodyOf = (bytes: Uint8Array) => ({
    ok: true,
    status: 200,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  });

  it('bounds the upstream fetch with an abort signal', async () => {
    let seenSignal: unknown;
    vi.stubGlobal('fetch', async (_url: string, init: { signal?: AbortSignal }) => {
      seenSignal = init.signal;
      return bodyOf(Buffer.from('hello'));
    });
    const out = await fetchWithEncoding('https://example.invalid/x.xml', 'application/xml', 1000);
    expect(Buffer.from(out).toString('utf8')).toBe('hello');
    expect(seenSignal).toBeInstanceOf(AbortSignal);
  });

  it('decompresses a still-gzipped body and passes plain bodies through', async () => {
    vi.stubGlobal('fetch', async () => bodyOf(gzipSync(Buffer.from('hello'))));
    const out = await fetchWithEncoding('https://example.invalid/x.xml', 'application/xml', 1000);
    expect(Buffer.from(out).toString('utf8')).toBe('hello');
  });

  it('rejects when the timeout fires instead of hanging', async () => {
    vi.stubGlobal(
      'fetch',
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason));
        }),
    );
    await expect(
      fetchWithEncoding('https://example.invalid/x.xml', 'application/xml', 20),
    ).rejects.toBeDefined();
  });

  it('reports a non-ok upstream status', async () => {
    vi.stubGlobal('fetch', async () => ({
      ok: false,
      status: 503,
      arrayBuffer: async () => new ArrayBuffer(0),
    }));
    await expect(
      fetchWithEncoding('https://example.invalid/x.xml', 'application/xml', 1000),
    ).rejects.toThrow(/upstream HTTP 503/);
  });
});
describe('corpus fidelity probe title selection (offline, issue #307 slice)', () => {
  it('defaults to Title 38 and a positional issue date, preserving current behavior', () => {
    expect(parseProbeArgs([])).toEqual({ issueDate: undefined, title: 38 });
    expect(parseProbeArgs(['2026-01-01'])).toEqual({ issueDate: '2026-01-01', title: 38 });
    expect(titleXmlUrl('2026-01-01', 38)).toContain('/full/2026-01-01/title-38.xml');
  });

  it('parses --title in both forms, in any position', () => {
    expect(parseProbeArgs(['--title', '12'])).toEqual({ issueDate: undefined, title: 12 });
    expect(parseProbeArgs(['2026-01-01', '--title=26'])).toEqual({
      issueDate: '2026-01-01',
      title: 26,
    });
    expect(parseProbeArgs(['--title', '7', '2026-01-01'])).toEqual({
      issueDate: '2026-01-01',
      title: 7,
    });
    expect(titleXmlUrl('2026-01-01', 12)).toContain('/full/2026-01-01/title-12.xml');
  });

  it('rejects invalid title values instead of fetching a nonsense URL', () => {
    expect(() => parseProbeArgs(['--title', '0'])).toThrow(/invalid --title/);
    expect(() => parseProbeArgs(['--title', 'abc'])).toThrow(/invalid --title/);
    expect(() => parseProbeArgs(['--title'])).toThrow(/invalid --title/);
    expect(() => parseProbeArgs(['--title='])).toThrow(/invalid --title/);
  });

  it('slices DIV8/DIV9 blocks for non-Title-38 citation shapes', () => {
    // Title 12 four-digit part (1026.17), Title 26 hyphenated section
    // (1.162-1), and an appendix — none of which the Title 38 corpus has.
    const xml =
      '<DIV8 N="1026.17" TYPE="SECTION"><HEAD>\u00a7 1026.17 Boundary.</HEAD><NOTE>pre <E>x</E> post</NOTE></DIV8>' +
      '<DIV8 N="1.162-1" TYPE="SECTION"><HEAD>\u00a7 1.162-1 Business expenses.</HEAD><FP>note text</FP></DIV8>' +
      '<DIV9 N="Appendix A to Part 1026" TYPE="APPENDIX"><HEAD>Appendix A</HEAD><P>appendix body</P></DIV9>';
    const blocks = splitBlocks(xml);
    expect(blocks.map((b) => b.citation)).toEqual([
      '1026.17',
      '1.162-1',
      'Appendix A to Part 1026',
    ]);
    expect(blocks[0]?.block).toContain('<NOTE>pre');
    expect(blocks[1]?.block).toContain('<FP>note text</FP>');
    expect(blocks[2]?.block).toContain('appendix body');
    // And the fragments the probe extracts from those blocks are contained
    // in what the real parser indexes for the four-digit-part section.
    const [section] = parseTitleXml(xml);
    expect(section?.citation).toBe('1026.17');
    const indexed = (section?.text ?? '').replace(/\s+/g, '');
    for (const fragment of elementText(blocks[0]?.block ?? '', 'NOTE')) {
      expect(indexed).toContain(fragment.replace(/\s+/g, ''));
    }
  });
});

describe('corpus fidelity probe --title all (offline, issue #307)', () => {
  const CATALOG = [
    { number: 1, up_to_date_as_of: '2026-01-01', latest_issue_date: '2026-01-01' },
    { number: 12, up_to_date_as_of: null, latest_issue_date: '2026-01-02' },
    { number: 26, reserved: false, up_to_date_as_of: '2026-01-03', latest_issue_date: null },
    { number: 35, reserved: true, up_to_date_as_of: null, latest_issue_date: null },
    { number: 36, up_to_date_as_of: null, latest_issue_date: null },
  ];

  it('parses --title all in both forms', () => {
    expect(parseProbeArgs(['--title', 'all'])).toEqual({ issueDate: undefined, title: 'all' });
    expect(parseProbeArgs(['2026-01-01', '--title=all'])).toEqual({
      issueDate: '2026-01-01',
      title: 'all',
    });
  });

  it('plans active titles only, with reserved titles skipped and catalog dates resolved', () => {
    const plan = planProbeTitles('all', CATALOG);
    expect(plan.titles).toEqual([1, 12, 26]);
    expect(plan.reserved).toEqual([35, 36]);
    expect(plan.dates.get(1)).toBe('2026-01-01');
    expect(plan.dates.get(12)).toBe('2026-01-02');
    expect(plan.dates.get(26)).toBe('2026-01-03');
  });

  it('a positional issue date overrides every catalog date in an --title all plan', () => {
    const plan = planProbeTitles('all', CATALOG, '2025-12-01');
    expect([...plan.dates.values()]).toEqual(['2025-12-01', '2025-12-01', '2025-12-01']);
  });

  it('a single-title plan keeps that title even when the catalog calls it reserved', () => {
    const plan = planProbeTitles(35, CATALOG);
    expect(plan.titles).toEqual([35]);
    expect(plan.dates.get(35)).toBeNull();
  });

  it('summarizes one synthetic title document offline', () => {
    const xml =
      '<DIV8 N="1.1" TYPE="SECTION"><HEAD>§ 1.1 Scope.</HEAD><FP>note text</FP>' +
      '<P>Body &#167; &amp; text.</P></DIV8>';
    const summary = summarizeTitle(xml, [
      { citation: '1.1', kind: 'section', text: '§ 1.1 Scope. note text Body wor\n\nd text.' },
    ]);
    expect(summary.provisions).toBe(1);
    expect(summary.appendices).toBe(0);
    expect(summary.numericEntities).toBe(1);
    expect(summary.namedEntities).toBe(1);
    expect(summary.splitProvisions).toBe(1);
    const fp = summary.rows.find((row) => row.class.startsWith('footnotes'));
    expect(fp).toMatchObject({ occurrences: 1, provisions: 1, intact: 1, lost: 0 });
  });

  it('continues past a failed title and reports per-title outcomes', async () => {
    const plan = planProbeTitles('all', CATALOG, '2026-01-01');
    const lines: string[] = [];
    const xml = '<DIV8 N="1.1" TYPE="SECTION"><HEAD>Head.</HEAD><FP>note text</FP></DIV8>';
    const { results, failures } = await runProbeTitles({
      titles: plan.titles,
      dates: plan.dates,
      fetchTitle: async (title) => {
        if (title === 12) throw new Error('upstream HTTP 503 for title-12');
        return {
          buffer: new TextEncoder().encode(xml),
          xml,
          sections: [{ citation: '1.1', kind: 'section', text: 'Head. note text' }],
        };
      },
      log: (line) => lines.push(line),
    });
    expect(results.map((r) => `${r.title}:${r.status}`)).toEqual(['1:ok', '12:failed', '26:ok']);
    expect(failures).toEqual([12]);
    expect(results[0]).toMatchObject({ provisions: 1, appendices: 0 });
    expect(results[1]?.error).toContain('upstream HTTP 503');
    expect(lines.some((l) => l.includes('title 1: ok'))).toBe(true);
    expect(lines.some((l) => l.includes('title 12: FAILED'))).toBe(true);
    expect(lines.some((l) => l.includes('title 26: ok'))).toBe(true);
  });

  it('refuses an empty or all-reserved catalog instead of reporting a vacuous success', () => {
    expect(() => planProbeTitles('all', [])).toThrow(/no active CFR titles/);
    expect(() =>
      planProbeTitles('all', [{ number: 35, reserved: true, up_to_date_as_of: null }]),
    ).toThrow(/no active CFR titles/);
    expect(() => planProbeTitles('all', [{ number: 51, up_to_date_as_of: '2026-01-01' }])).toThrow(
      /invalid title number/,
    );
  });

  it('dedupes repeated catalog entries and keeps active/reserved disjoint', () => {
    const plan = planProbeTitles('all', [
      { number: 1, up_to_date_as_of: '2026-01-01' },
      { number: 1, up_to_date_as_of: '2026-01-01' },
      { number: 1, reserved: true },
      { number: 2, reserved: true },
    ]);
    expect(plan.titles).toEqual([1]);
    expect(plan.reserved).toEqual([2]);
  });

  it('treats a missing date field as active-with-no-date, not reserved (mirrors the sync catalog)', () => {
    const plan = planProbeTitles('all', [
      { number: 1, up_to_date_as_of: '2026-01-01', latest_issue_date: '2026-01-01' },
      { number: 7, up_to_date_as_of: null },
      { number: 9 },
    ]);
    expect(plan.titles).toEqual([1, 7, 9]);
    expect(plan.reserved).toEqual([]);
    expect(plan.dates.get(7)).toBeNull();
    expect(plan.dates.get(9)).toBeNull();
  });

  it('rejects wrong-typed catalog fields instead of planning nonsense fetches', () => {
    expect(() =>
      planProbeTitles('all', [
        { number: 1, reserved: 'true', up_to_date_as_of: '2026-01-01', latest_issue_date: null },
      ]),
    ).toThrow(/non-boolean reserved/);
    expect(() =>
      planProbeTitles('all', [
        { number: 1, reserved: null, up_to_date_as_of: '2026-01-01', latest_issue_date: null },
      ]),
    ).toThrow(/non-boolean reserved/);
    expect(() =>
      planProbeTitles('all', [{ number: 1, up_to_date_as_of: 20260101, latest_issue_date: null }]),
    ).toThrow(/invalid up_to_date_as_of/);
    expect(() =>
      planProbeTitles('all', [{ number: 1, up_to_date_as_of: null, latest_issue_date: {} }]),
    ).toThrow(/invalid latest_issue_date/);
  });

  it('upgrades a duplicate catalog entry date from null to a real date', () => {
    const plan = planProbeTitles('all', [
      { number: 1 },
      { number: 1, up_to_date_as_of: '2026-02-02', latest_issue_date: null },
    ]);
    expect(plan.titles).toEqual([1]);
    expect(plan.dates.get(1)).toBe('2026-02-02');
  });

  it('single-title plans share the all-mode catalog hygiene', () => {
    // Wrong-typed duplicate throws in either order (every matching entry
    // is inspected, not just the first find() hit).
    expect(() =>
      planProbeTitles(1, [
        { number: 1, up_to_date_as_of: '2026-02-02' },
        { number: 1, reserved: 'true', up_to_date_as_of: '2026-02-02' },
      ]),
    ).toThrow(/non-boolean reserved/);
    expect(() =>
      planProbeTitles(1, [
        { number: 1, reserved: 'true', up_to_date_as_of: '2026-02-02' },
        { number: 1, up_to_date_as_of: '2026-02-02' },
      ]),
    ).toThrow(/non-boolean reserved/);
    // A later duplicate can supply the date the first entry lacked.
    expect(
      planProbeTitles(1, [
        { number: 1 },
        { number: 1, up_to_date_as_of: '2026-02-02', latest_issue_date: null },
      ]).dates.get(1),
    ).toBe('2026-02-02');
    // A null catalog entry fails cleanly, not with a raw TypeError.
    expect(() =>
      planProbeTitles(1, [
        null as unknown as Record<string, unknown>,
        { number: 1, up_to_date_as_of: '2026-02-02' },
      ]),
    ).toThrow(/invalid title number/);
  });

  it('records a missing issue date as that title failure without fetching', async () => {
    const lines: string[] = [];
    let fetched = false;
    const { results, failures } = await runProbeTitles({
      titles: [35],
      dates: new Map([[35, null]]),
      fetchTitle: async () => {
        fetched = true;
        throw new Error('must not be called');
      },
      log: (line) => lines.push(line),
    });
    expect(fetched).toBe(false);
    expect(results[0]?.status).toBe('failed');
    expect(failures).toEqual([35]);
  });

  it('pre-scanned version timeline matches versionAt at every offset', () => {
    const xml =
      '<!-- <?xml version="1.1"?> -->' +
      '<ECFR><![CDATA[<?xml version="1.1"?>]]>' +
      '<DIV8 N="1.1"><P>a</P></DIV8>' +
      '<?xml version="1.1"?>' +
      '<DIV8 N="1.2"><P>b</P></DIV8>' +
      '<?pi reset="yes"?>' +
      '<DIV8 N="1.3"><P>c</P></DIV8></ECFR>';
    const timeline = buildVersionTimeline(xml);
    for (let offset = 0; offset <= xml.length; offset += 1) {
      expect(versionFromTimeline(timeline, offset)).toBe(versionAt(xml, offset));
    }
  });
});
