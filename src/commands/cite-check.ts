import { readFileSync } from 'node:fs';
import type { AppConfig } from '../config.js';
import { openDemoStore } from '../core/demo-data.js';
import { verifyCitationsInStore, type CitationVerificationReport } from '../core/cite-check.js';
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
): Promise<CitationVerificationReport> {
  const inputText =
    options.text !== undefined
      ? options.text
      : options.filePath !== undefined
        ? readFileSync(options.filePath, 'utf8')
        : '';

  const store =
    options.demo === true
      ? openDemoStore()
      : Store.open(config.indexPath, { allowSchemaUpgrade: true });
  try {
    if (options.demo !== true) {
      await ensureIndex(store, config, logger);
    }
    return verifyCitationsInStore(store, inputText, options.title);
  } finally {
    store.close();
  }
}

/** Format a citation verification report as human-readable terminal text. */
export function formatCiteCheckReport(report: CitationVerificationReport): string {
  const { summary, citations } = report;
  const lines: string[] = [
    `Checked ${summary.total} citation(s): ${summary.verified} verified, ${summary.missing} missing, ${summary.unindexedTitle} unindexed title, ${summary.ambiguous} ambiguous${summary.truncated ? ' (truncated at limit)' : ''}`,
  ];
  for (const item of citations) {
    if (item.status === 'verified') {
      lines.push(
        `  [OK] ${item.title} CFR ${item.citation} — ${item.heading ?? ''} (as of ${item.issueDate ?? 'unknown'})`,
      );
    } else if (item.status === 'ambiguous') {
      lines.push(`  [AMBIGUOUS] ${item.raw} — candidates: ${(item.candidates ?? []).join(', ')}`);
    } else if (item.status === 'unindexed_title') {
      lines.push(`  [UNINDEXED] ${item.raw} — Title ${item.title} is not in the local index`);
    } else {
      lines.push(`  [MISSING] ${item.raw} — not found in the local index`);
    }
  }
  return `${lines.join('\n')}\n`;
}
