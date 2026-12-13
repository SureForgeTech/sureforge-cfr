import { describe, expect, it } from 'vitest';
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
  elementText: (block: string, tag: string, options?: { xmlVersion?: number }) => string[];
  declaredXmlVersion: (xml: string) => number;
}

// The probe is a plain .mjs tool with no type declarations, and this
// repository type-checks its tests. The specifier is therefore held in a
// variable: TypeScript then resolves nothing (so it does not demand
// declarations for the tool) and the tool's shape is stated by the
// interface above instead. Do NOT inline this back into a literal import.
const PROBE_SPECIFIER = '../tools/corpus-fidelity-probe.mjs';
const probe = (await import(PROBE_SPECIFIER)) as ProbeModule;
const { ELEMENT_PATTERNS, elementText, declaredXmlVersion } = probe;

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
});
