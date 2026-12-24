import { readFileSync, statSync } from 'node:fs';
import type { AppConfig } from '../config.js';
import { openDemoStore } from '../core/demo-data.js';
import { MAX_CITE_CHECK_CHARS } from '../core/cite-check.js';
import { ServiceError } from '../core/errors.js';
import { PART_NUMBER_PATTERN } from '../core/part-number.js';
import { checkCitations, type CitationCheck } from '../core/service.js';
import { Store } from '../core/store.js';
import type { Logger } from '../logger.js';
import { ensureIndex } from './ensure-index.js';

export interface CiteCheckOptions {
  readonly filePath?: string | undefined;
  readonly text?: string | undefined;
  readonly title?: number | undefined;
  readonly demo?: boolean | undefined;
}

/** Run offline citation verification against the local CFR index. */
export async function runCiteCheckCommand(
  config: AppConfig,
  logger: Logger,
  options: CiteCheckOptions,
): Promise<CitationCheck> {
  let inputText = '';
  if (options.text !== undefined) {
    inputText = options.text;
  } else if (options.filePath !== undefined) {
    const stat = statSync(options.filePath);
    if (!stat.isFile()) {
      throw new ServiceError('cite-check input path must be a regular file', 'invalid_input');
    }
    if (stat.size > MAX_CITE_CHECK_CHARS * 4) {
      throw new ServiceError(
        `input file exceeds maximum length of ${MAX_CITE_CHECK_CHARS} characters`,
        'invalid_input',
      );
    }
    inputText = readFileSync(options.filePath, 'utf8');
  }

  const store =
    options.demo === true
      ? openDemoStore()
      : Store.open(config.indexPath, { allowSchemaUpgrade: true });
  try {
    if (options.demo !== true) {
      await ensureIndex(store, config, logger);
    }
    return checkCitations(store, inputText, options.title);
  } finally {
    store.close();
  }
}

/**
 * Whether a citation names a PART rather than a provision.
 *
 * A part is a bare number (`15`); a section always carries the dot. The
 * report prints `48 CFR part 15` for a part, because `48 CFR 15` reads
 * like a section. The shape of a part number is the shared one
 * (`core/part-number.ts`).
 */
function isPartCitation(citation: string): boolean {
  return PART_NUMBER_PATTERN.test(citation);
}

/** Format a citation verification report as human-readable terminal text. */
export function formatCiteCheckReport(report: CitationCheck): string {
  const { summary, citations } = report;
  const lines: string[] = [
    `Checked ${summary.total} citation(s): ${summary.verified} verified, ${summary.missing} missing, ${summary.unindexedTitle} unindexed title, ${summary.ambiguous} ambiguous${summary.truncated ? ' (truncated at limit)' : ''}`,
  ];
  // The REFUSALS come before the citations: a refused form is the
  // document's own defect, and the label says WHICH one.
  for (const warning of report.warnings ?? []) {
    const label = warning.kind === 'unsupported' ? 'UNSUPPORTED' : 'MISMATCH';
    lines.push(`  [${label}] ${warning.raw} — ${warning.message}`);
  }
  for (const item of citations) {
    if (item.status === 'verified') {
      // A PART carries no heading here, so the line says what it knows.
      const heading = item.heading === null ? '' : ` — ${item.heading}`;
      const label = isPartCitation(item.citation)
        ? `${item.title} CFR part ${item.citation}`
        : `${item.title} CFR ${item.citation}`;
      lines.push(`  [OK] ${label}${heading} (as of ${item.issueDate ?? 'unknown'})`);
    } else if (item.status === 'ambiguous') {
      lines.push(`  [AMBIGUOUS] ${item.raw} — candidates: ${(item.candidates ?? []).join(', ')}`);
    } else if (item.status === 'unindexed_title') {
      lines.push(`  [UNINDEXED] ${item.raw} — Title ${item.title} is not in the local index`);
    } else {
      lines.push(`  [MISSING] ${item.raw} — not found in the local index`);
    }
  }
  if (report.indexNotice !== undefined) lines.push(`warning: ${report.indexNotice}`);
  return `${lines.join('\n')}\n`;
}
