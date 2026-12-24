import { agencyRefusal, normalizeTitledCitation } from '../core/citations.js';
import { ServiceError } from '../core/errors.js';
import { redlineSection, type SectionRedline } from '../core/redline.js';
import type { Logger } from '../logger.js';
import { createEcfrApi } from './ensure-index.js';

/**
 * `cfr-free redline <from> <to> <citation>` — line-level redline of one
 * provision between two eCFR issue dates.
 *
 * Like `diff`, nothing is PERSISTED between calls: both dates' full-title
 * XML is fetched and the one provision extracted from each — no index
 * interaction at all, which is why this command takes no config (every
 * argument is required; unlike `diff`'s default `to`, a redline cannot guess
 * its dates). The client's own short-lived memo may serve either document
 * from memory (see `src/core/ecfr.ts`).
 *
 * @throws {ServiceError} (`invalid_input`) for bad dates/citations,
 *   (`not_found`) when the citation is in neither date's parse.
 * @throws {SyncError} when either date parses to zero sections.
 */
export async function runRedlineCommand(
  logger: Logger,
  fromDate: string,
  toDate: string,
  citation: string,
  title?: number,
): Promise<SectionRedline> {
  // A REFUSAL is the citation's own answer: the prefix and the cited part
  // disagree, or the supplement is not one this reader supports. The title
  // IS named — asking for it again would hide the real problem, which is
  // the citation, not the title.
  const refusal = agencyRefusal(citation);
  if (refusal !== null) throw new ServiceError(refusal.message, 'invalid_input');
  const selected = title ?? normalizeTitledCitation(citation)?.title;
  if (selected === undefined) {
    throw new ServiceError('include the title in the citation or pass --title', 'invalid_input');
  }
  return await redlineSection(
    { ecfr: createEcfrApi(), logger },
    fromDate,
    toDate,
    citation,
    selected,
  );
}

/**
 * Render a redline for stdout: the summary line, then — when there are hunks
 * — a legend header and one line per hunk in the orchestrator-pinned format
 * `L{from} | L{to} | {prefix}{text}`:
 *
 * - anchors are the hunk's 1-based line numbers, `L-` when that side has no
 *   counterpart line (additions have no from-line, deletions no to-line);
 * - prefix is `-` for a deletion, `+` for an addition, and a single space
 *   for an unchanged line, so the content column reads as the redline itself;
 * - coarse-fallback hunks render through the same fields — their anchors
 *   point at the two whole-text blocks.
 *
 * Exit-code policy lives in the CLI: a redline WITH changes is a success (0),
 * exactly like `diff`.
 */
export function formatSectionRedline(report: SectionRedline): string {
  const lines = [
    `Section ${report.citation}: ${report.status} between ${report.fromIssueDate} and ${report.toIssueDate}`,
  ];
  if (report.hunks.length > 0) {
    lines.push(`        | ${report.fromIssueDate} | ${report.toIssueDate} | text`);
    for (const hunk of report.hunks) {
      const prefix = hunk.type === 'del' ? '-' : hunk.type === 'add' ? '+' : ' ';
      lines.push(`L${hunk.fromLine ?? '-'} | L${hunk.toLine ?? '-'} | ${prefix}${hunk.text}`);
    }
  }
  lines.push('');
  lines.push(`Note: ${report.notice}`);
  return `${lines.join('\n')}\n`;
}
