import {
  exactPublishedCitation,
  EXTENDED_GRAMMAR,
  lookupKeys,
  normalizeCitation,
  normalizeTitledCitation,
} from './citations.js';
import { UpstreamFormatError } from './errors.js';
import type { EcfrApi } from './ecfr.js';
import { HttpError } from './http-client.js';
import { escapeMarkdownLinks, type RawSection } from './xml.js';
import type { Logger } from '../logger.js';

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  ldquo: '“',
  lsquo: '‘',
  lt: '<',
  mdash: '—',
  nbsp: ' ',
  ndash: '–',
  quot: '"',
  rdquo: '”',
  sect: '§',
};

function decode(value: string): string {
  return value
    .replace(/&#(?:x([0-9a-f]+)|([0-9]+));/gi, (entity, hex?: string, dec?: string) => {
      const code = Number.parseInt(hex ?? dec ?? '', hex === undefined ? 10 : 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    })
    .replace(/&([a-z]+);/gi, (entity, name: string) => ENTITIES[name.toLowerCase()] ?? entity);
}

function attrs(html: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of html.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    found.set((match[1] ?? '').toLowerCase(), decode(match[2] ?? match[3] ?? match[4] ?? ''));
  }
  return found;
}

function sectionBody(html: string): string {
  const opening = /<div\b([^>]*)>/gi;
  for (let match = opening.exec(html); match !== null; match = opening.exec(html)) {
    if (
      !attrs(match[1] ?? '')
        .get('class')
        ?.split(/\s+/)
        .includes('section')
    )
      continue;
    const tags = /<\/?div\b[^>]*>/gi;
    tags.lastIndex = opening.lastIndex;
    let depth = 1;
    for (let tag = tags.exec(html); tag !== null; tag = tags.exec(html)) {
      depth += /^<\//.test(tag[0]) ? -1 : 1;
      if (depth === 0) return html.slice(opening.lastIndex, tag.index);
    }
    break;
  }
  throw new UpstreamFormatError('eCFR renderer HTML has no complete section container');
}

function hierarchy(metadata: Record<string, unknown>): Array<[string, string]> {
  const raw = metadata.hierarchy ?? metadata.path;
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split('/').filter(Boolean)
      : [];
  return items.flatMap((item): Array<[string, string]> => {
    if (typeof item === 'string') {
      const match =
        /^(title|subtitle|chapter|subchapter|part|subpart|subject[_-]group|section|appendix)[:_-](.+)$/i.exec(
          item.replace(/^\/+/, ''),
        );
      return match ? [[(match[1] ?? '').replace('-', '_').toLowerCase(), match[2] ?? '']] : [];
    }
    if (typeof item !== 'object' || item === null) return [];
    const entry = item as Record<string, unknown>;
    const type = entry.type ?? entry.level;
    const id = entry.identifier ?? entry.id ?? entry.number;
    return typeof type === 'string' && (typeof id === 'string' || typeof id === 'number')
      ? [[type.toLowerCase().replace('-', '_'), String(id)]]
      : [];
  });
}

function stripTags(input: string): string {
  let output = '';
  let index = 0;
  while (index < input.length) {
    const open = input.indexOf('<', index);
    if (open === -1) return output + input.slice(index);
    output += input.slice(index, open);
    const close = input.indexOf('>', open + 1);
    if (close === -1) return output + input.slice(open);
    index = close + 1;
  }
  return output;
}

function stripMedia(html: string): string {
  let output = '';
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf('<', index);
    if (open === -1) return output + html.slice(index);
    output += html.slice(index, open);
    const close = html.indexOf('>', open + 1);
    if (close === -1) return output + html.slice(open);
    const name = html
      .slice(open + 1, close)
      .trim()
      .toLowerCase();
    const tag = name.split(/\s/, 1)[0] ?? '';
    if (!name.startsWith('/') && (tag === 'script' || tag === 'style')) {
      const endTag = `</${tag}`;
      const end = html.toLowerCase().indexOf(endTag, close + 1);
      if (end === -1) return output;
      const endClose = html.indexOf('>', end + endTag.length);
      if (endClose === -1) return output;
      index = endClose + 1;
      continue;
    }
    output += html.slice(open, close + 1);
    index = close + 1;
  }
  return output;
}

/**
 * The text of one table cell.
 *
 * A cell can hold line breaks or several paragraphs (`10<br>20`,
 * `<p>First</p><p>Second</p>`). Stripping the tags first would glue the
 * words together ("1020", "FirstSecond") and silently alter the regulatory
 * table, so the boundaries become spaces BEFORE the tags go.
 */
function cellText(html: string): string {
  const spaced = html
    .replace(/<br\b[^>]*>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6]|blockquote)\s*>/gi, ' ');
  return decode(stripTags(spaced)).replace(/\s+/g, ' ').trim();
}

function render(html: string): { text: string; markdown: string } {
  const tables: Array<{ text: string; markdown: string }> = [];
  const body = stripMedia(html)
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_all, raw: string, label: string) => {
      const href = attrs(raw).get('href');
      let link = '';
      if (href !== undefined) {
        try {
          const url = new URL(href, 'https://www.ecfr.gov');
          if (url.protocol === 'https:' && url.username === '' && url.password === '') {
            link = ` (${url.href})`;
          }
        } catch {
          // Omit malformed or executable destinations.
        }
      }
      return `${label}${link}`;
    })
    .replace(/<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi, (_all, table: string) => {
      const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)].map((row) =>
        [...(row[1] ?? '').matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)\s*>/gi)].map((cell) =>
          cellText(cell[1] ?? ''),
        ),
      );
      const md = rows.map(
        (row) =>
          `| ${row.map((cell) => cell.replace(/\\/g, '\\\\').replace(/\|/g, '\\|')).join(' | ')} |`,
      );
      if (md.length > 0) md.splice(1, 0, `| ${(rows[0] ?? []).map(() => '---').join(' | ')} |`);
      tables.push({
        text: rows.map((row) => row.join(' | ')).join('\n'),
        markdown: md.join('\n'),
      });
      return `__CFR_TABLE_${tables.length - 1}__`;
    })
    .replace(/<\/p\s*>/gi, '\n\n')
    .replace(/<p\b[^>]*>/gi, '')
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/li\s*>/gi, '\n')
    .replace(/<\/(?:h[1-6]|blockquote|div)\s*>/gi, '\n\n');
  const clean = (source: string, field: 'text' | 'markdown'): string =>
    decode(stripTags(source))
      .replace(
        /__CFR_TABLE_(\d+)__/g,
        (_token, index: string) => tables[Number(index)]?.[field] ?? '',
      )
      .replace(/[ \t]+\n/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  return { text: clean(body, 'text'), markdown: clean(body, 'markdown') };
}

function parseMetadata(raw: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw ?? '');
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error();
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new UpstreamFormatError('eCFR renderer hierarchy metadata is invalid');
  }
}

function assertRendererCitation(
  metadata: Record<string, unknown>,
  expected: string,
  title: number,
): { citation: string; kind: 'section' | 'appendix'; title?: number } {
  const published = typeof metadata.citation === 'string' ? metadata.citation : null;
  const named =
    published === null
      ? null
      : (normalizeTitledCitation(published, EXTENDED_GRAMMAR) ??
        normalizeCitation(published, EXTENDED_GRAMMAR));
  const wanted = normalizeCitation(expected, EXTENDED_GRAMMAR);
  if (
    named === null ||
    wanted === null ||
    named.kind !== 'section' ||
    ('title' in named && named.title !== title)
  ) {
    throw new UpstreamFormatError('eCFR renderer citation does not match the requested section');
  }
  // The identifier the CFR PUBLISHES wins: a provision published under a
  // parenthesis (Title 48 § 312.202(d)) is stored under THAT identifier,
  // not under the body under it. The request may name either form — the
  // published identifier or the body under it — so both are accepted.
  const exact = published === null ? null : exactPublishedCitation(published, EXTENDED_GRAMMAR);
  const citation = exact ?? named.citation.toLowerCase();
  const accepted = lookupKeys(expected, wanted.citation, EXTENDED_GRAMMAR).map((key) =>
    key.toLowerCase(),
  );
  if (!accepted.includes(citation.toLowerCase())) {
    throw new UpstreamFormatError('eCFR renderer citation does not match the requested section');
  }
  return { citation, kind: named.kind, ...('title' in named ? { title: named.title } : {}) };
}

function headingAfterCitation(rawHeading: string, citation: string): string {
  let heading = decode(stripTags(rawHeading)).replace(/\s+/g, ' ').trim();
  for (const prefix of [`§ ${citation}`, citation]) {
    if (heading.toLowerCase().startsWith(prefix.toLowerCase())) {
      heading = heading.slice(prefix.length).trim();
      break;
    }
  }
  return heading;
}

function pathField(pathParts: ReadonlyArray<[string, string]>, name: string): string | null {
  return pathParts.find(([type]) => type === name)?.[1] ?? null;
}

/** Parse one section from eCFR's enhanced renderer response. */
export function parseSectionRenderer(html: string, expected: string, title: number): RawSection {
  const section = sectionBody(html);
  const headingMatch = /<h4\b([^>]*)>([\s\S]*?)<\/h4\s*>/i.exec(section);
  if (headingMatch === null) {
    throw new UpstreamFormatError('eCFR renderer section has no h4 heading');
  }
  const metadata = parseMetadata(attrs(headingMatch[1] ?? '').get('data-hierarchy-metadata'));
  const named = assertRendererCitation(metadata, expected, title);
  const pathParts = hierarchy(metadata);
  if (pathParts.length === 0) throw new UpstreamFormatError('eCFR renderer section has no path');
  const rendered = render(section.slice(headingMatch.index + headingMatch[0].length));
  return {
    title,
    citation: named.citation,
    kind: 'section',
    heading: headingAfterCitation(headingMatch[2] ?? '', named.citation),
    chapter: pathField(pathParts, 'chapter'),
    subchapter: pathField(pathParts, 'subchapter'),
    part: pathField(pathParts, 'part'),
    subpart: pathField(pathParts, 'subpart'),
    subjectGroup: pathField(pathParts, 'subject_group'),
    path: `/${pathParts.map(([type, id]) => `${type}:${id}`).join('/')}`,
    text: rendered.text,
    markdown: escapeMarkdownLinks(rendered.markdown),
  };
}

/**
 * Use the renderer after XML failure; a renderer 404 means this section is absent.
 *
 * The log line lives HERE, not in the caller: the fallback happens when the
 * renderer is actually asked for the provision. A caller that logged it
 * before the call announced a fallback that never happened — the error
 * above is re-raised without a single request, so the log said "falling
 * back to section renderer" for a read that only ever failed.
 */
export async function fetchSectionRendererFallback(
  ecfr: EcfrApi,
  date: string,
  title: number,
  citation: string,
  fullTitleError: unknown,
  logger?: Logger,
): Promise<RawSection | null> {
  if (!(fullTitleError instanceof HttpError)) throw fullTitleError;
  logger?.info('falling back to section renderer', { date, citation });
  try {
    const html = await ecfr.getSectionRenderer(date, title, citation);
    return parseSectionRenderer(html, citation, title);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return null;
    throw fullTitleError;
  }
}
