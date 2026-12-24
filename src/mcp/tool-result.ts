import type { Logger } from '../logger.js';
import { clientSafeMessage } from './client-safe.js';

/**
 * The shape every MCP tool result on this server has: the text channel (the
 * MCP spec requires a content array on a tool result), the machine contract
 * (the SDK requires `structuredContent` whenever a tool declares an output
 * schema), and the error marker.
 */
export type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/**
 * Whether the local index can answer now. `preparing` means it cannot;
 * `partial` means it can, but not for every configured title.
 */
export type IndexAvailability =
  | { readonly kind: 'ready' }
  | { readonly kind: 'preparing'; readonly message: string }
  | { readonly kind: 'partial'; readonly message: string };

/** Said beside the coverage message: one match in part of the index is not proof of only one. */
const BARE_CITATION_NOTE =
  'A citation given without its title may also match a title that is not here yet.';

/** Put the coverage warning ahead of an answer, and in its `indexNotice` field. */
function withNotice(result: ToolResult, message: string): ToolResult {
  const content: ToolResult['content'] = [{ type: 'text', text: message }, ...result.content];
  const structured = result.structuredContent;
  if (structured === undefined) return { ...result, content };
  const own = structured['indexNotice'];
  const indexNotice = typeof own === 'string' ? `${message} ${own}` : message;
  return { ...result, content, structuredContent: { ...structured, indexNotice } };
}

/**
 * Run a tool's work under ONE error contract (CR-18).
 *
 * The full detail goes to the server-side log; the client receives the
 * sanitized message only (documented guidance verbatim, everything else the
 * fixed generic — src/mcp/client-safe.ts). Every tool handler goes through
 * this wrapper, so the contract exists once: a change to the error shape
 * cannot be made ten times, and no copy can be missed.
 *
 * `availability` holds a tool back while the index is being built, and marks
 * its answer, a miss included, while titles are absent.
 */
export async function runTool(
  logger: Logger,
  toolName: string,
  work: () => Promise<ToolResult>,
  availability?: () => IndexAvailability,
): Promise<ToolResult> {
  let notice: string | undefined;
  let result: ToolResult;
  try {
    const index: IndexAvailability = availability?.() ?? { kind: 'ready' };
    if (index.kind === 'preparing') {
      return { content: [{ type: 'text', text: index.message }], isError: true };
    }
    if (index.kind === 'partial') notice = `${index.message} ${BARE_CITATION_NOTE}`;
    result = await work();
  } catch (error) {
    logger.error(`tool ${toolName} failed`, {
      message: error instanceof Error ? error.message : String(error),
    });
    result = {
      content: [{ type: 'text', text: `Error: ${clientSafeMessage(error)}` }],
      isError: true,
    };
  }
  return notice === undefined ? result : withNotice(result, notice);
}

/**
 * Render a tool result for the TEXT channel (CR-27).
 *
 * The structured channel already carries the payload, field by field. The
 * text channel exists because the MCP spec requires a content array — not
 * because the payload needs a second copy — so it renders the same
 * information as prose a model can read: scalars as `label: value` lines,
 * string lists comma-joined, object lists one entry per line, nested objects
 * indented. It is deliberately NOT a JSON dump of the payload: that
 * duplicated every byte and inflated it with indentation.
 *
 * `bodyFields` names the fields that hold the same long text in two
 * renderings (a provision's `markdown` and `text`). Only the first is
 * rendered, at the end of the text; the rest are dropped, so a section
 * result ships its body once instead of four times.
 */
export function renderToolText(
  payload: Record<string, unknown>,
  bodyFields: readonly string[] = [],
): string {
  const meta: string[] = [];
  let body = '';
  for (const [key, value] of Object.entries(payload)) {
    if (bodyFields.includes(key)) {
      if (body === '' && typeof value === 'string') body = value;
      continue;
    }
    meta.push(...renderField(key, value));
  }
  return body === '' ? meta.join('\n') : [...meta, '', body].join('\n');
}

/**
 * A value on the one line its label owns.
 *
 * The text channel is `label: value` lines, and a reader (a model) takes each
 * line start as a label. A value that carries a line break could start a line
 * of its own and forge a label of ours — `\nissueDate: 2099-01-01` inside a
 * snippet or a heading. The upstream's text is the value's author, not us, so
 * its line breaks become spaces. The body fields are the one place text keeps
 * its lines: they come last, after a blank line, with no label to forge.
 */
function oneLine(value: string): string {
  // No `\s*` around the run: an unanchored one backtracks over every space
  // in a long label (quadratic), and the surrounding spaces are harmless.
  return value.replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, ' ').trim();
}

/** One field of the text rendering; `null` is rendered, absent is not. */
function renderField(key: string, value: unknown, indent = ''): string[] {
  if (value === undefined) return [];
  if (value === null) return [`${indent}${key}: (none)`];
  if (typeof value === 'string') {
    const line = oneLine(value);
    return line === '' ? [] : [`${indent}${key}: ${line}`];
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return [`${indent}${key}: ${String(value)}`];
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${indent}${key}: (none)`];
    if (value.every((entry) => typeof entry === 'string')) {
      return [`${indent}${key}: ${value.map(oneLine).join(', ')}`];
    }
    return [`${indent}${key}:`, ...value.flatMap((entry) => renderEntry(entry, indent))];
  }
  const entries = Object.entries(value as Record<string, unknown>);
  return [
    `${indent}${key}:`,
    ...entries.flatMap(([childKey, childValue]) =>
      renderField(childKey, childValue, `${indent}  `),
    ),
  ];
}

/** One entry of an object list. */
function renderEntry(entry: unknown, indent: string): string[] {
  if (typeof entry !== 'object' || entry === null) {
    return [`${indent}  - ${typeof entry === 'string' ? oneLine(entry) : String(entry)}`];
  }
  const entries = Object.entries(entry as Record<string, unknown>);
  return entries.flatMap(([key, value]) => renderField(key, value, `${indent}  `));
}
