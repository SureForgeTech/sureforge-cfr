import path from 'node:path';
import type { AppConfig } from '../config.js';
import { CORPUS_RECEIPT_LIMIT, corpusHash } from '../core/changes.js';
import { ServiceError } from '../core/errors.js';
import { inspectPathShape } from '../core/path-shape.js';
import { DEFAULT_TITLE, JournalSidecarError, SchemaVersionError, Store } from '../core/store.js';
import type { Logger } from '../logger.js';

/**
 * `cfr-free verify [snapshot]` — prove whether the local index, or a stored
 * snapshot of it, is internally usable and whether the corpus receipt it
 * records still describes its current rows.
 *
 * Per-title: verifies one title or every stored title (against that title's own
 * receipt). With no --title (or `--title all`) every stored title is verified;
 * `--title N` verifies that title alone. A single-title index keeps the
 * original one-block output shape.
 */

/** The receipt verdict: the recorded hash is gone, agrees, or disagrees. */
export type CorpusReceiptStatus = 'match' | 'mismatch' | 'absent';

export interface VerifyReport {
  /** The file verified (the configured index path or the resolved snapshot). */
  readonly path: string;
  /** The CFR title this report covers. */
  readonly title: number;
  /** Sections in the file for this title. */
  readonly sections: number;
  /** Appendices in the file for this title. */
  readonly appendices: number;
  /**
   * The recorded eCFR issue date (per-title key, legacy key as fallback for
   * Title 38), or null when the file records none.
   */
  readonly issueDate: string | null;
  /** Whether the recorded receipt still describes the current rows. */
  readonly receipt: CorpusReceiptStatus;
  /** The corpus receipt recorded for this title (legacy fallback for Title 38). */
  readonly recordedCorpusHash: string | null;
  /** The receipt recomputed from the store's current rows for this title. */
  readonly recomputedCorpusHash: string;
}

function refuse(detail: string): ServiceError {
  return new ServiceError(detail, 'invalid_input');
}

/**
 * Why the file could not be opened, in words the reader can act on.
 *
 * A refusal with a KNOWN cause names it: an index written by an older
 * cfr-free is not a broken file (it is upgraded in place by
 * `cfr-free update`), and a write-ahead log beside it holds changes the
 * file alone does not have (the program writing it has to close first).
 */
function openRefusal(error: unknown): string {
  if (error instanceof SchemaVersionError) {
    return (
      `this index was written by an older cfr-free (schema version ${error.version}) — run ` +
      '`cfr-free update` to upgrade it in place, which keeps every provision'
    );
  }
  if (error instanceof JournalSidecarError) {
    // The reason, without the path of the index: the reader's line says
    // what to do, and the path stays in the log.
    return `cannot open as a cfr-free index — ${error.reason}`;
  }
  return 'cannot open as a cfr-free index — the file is missing, unreadable, locked, has journal sidecars, or is not a cfr-free index';
}

function verifyOneTitle(store: Store, resolved: string, title: number): VerifyReport {
  const { sections, appendices } = store.countProvisions(title);
  const issueDate =
    store.getMeta(`title.${title}.issue_date`) ??
    (title === DEFAULT_TITLE ? store.getMeta('issue_date') : null);
  const recomputedCorpusHash = corpusHash(store.snapshotTextHashes(title));
  const recordedCorpusHash =
    store.getMeta(`title.${title}.corpus_hash`) ??
    (title === DEFAULT_TITLE ? store.getMeta('corpus_hash') : null);
  const receipt: CorpusReceiptStatus =
    recordedCorpusHash === null
      ? 'absent'
      : recordedCorpusHash === recomputedCorpusHash
        ? 'match'
        : 'mismatch';
  return {
    path: resolved,
    title,
    sections,
    appendices,
    issueDate,
    receipt,
    recordedCorpusHash,
    recomputedCorpusHash,
  };
}

/**
 * Verify the index at `config.indexPath`, or the stored snapshot at
 * `snapshot`. Never creates or repairs the file.
 *
 * @param title A CFR title number to verify that title alone; `all` (or
 *   omitted) verifies every stored title against its own receipt.
 */
export function runVerifyCommand(
  config: AppConfig,
  logger: Logger,
  snapshot?: string,
  title?: number | 'all',
): VerifyReport[] {
  const resolved = snapshot === undefined ? config.indexPath : path.resolve(snapshot);
  const shape = inspectPathShape(resolved);
  if (shape.kind === 'missing') {
    logger.warn('verification found no file', { path: resolved });
    throw refuse(
      'no index or snapshot here — run `cfr-free update` first, or store a snapshot with `cfr-free export <path>`',
    );
  }
  if (shape.kind === 'unreadable') {
    logger.warn('verification could not inspect the file', {
      path: resolved,
      detail: shape.detail,
    });
    throw refuse('cannot be read — it must be a readable cfr-free index file');
  }
  if (shape.kind === 'not-a-regular-file') {
    logger.warn('verification refused a file that is not a regular file', { path: resolved });
    throw refuse('not a regular file — it must be a cfr-free index file');
  }
  let store: Store;
  try {
    store = Store.open(resolved, { readOnly: snapshot === undefined ? 'live' : true });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    logger.warn('verification refused the file', { path: resolved, detail });
    throw refuse(openRefusal(error));
  }
  try {
    const reports = store.readSnapshot(() => {
      let titles: number[];
      if (title === 'all' || title === undefined) {
        titles = store.storeSummary().titles;
        if (titles.length === 0) titles = [DEFAULT_TITLE];
      } else {
        titles = [title];
      }
      return titles.map((t) => verifyOneTitle(store, resolved, t));
    });
    for (const report of reports) {
      logger.info('index verified', {
        path: resolved,
        title: report.title,
        sections: report.sections,
        appendices: report.appendices,
        issueDate: report.issueDate,
        receipt: report.receipt,
      });
    }
    return reports;
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    logger.warn('verification could not read the file', { path: resolved, detail });
    throw refuse('cannot read the file as a cfr-free index');
  } finally {
    store.close();
  }
}

/** Render a verification report for stdout: concise human text. */
export function formatVerifyReport(reports: readonly VerifyReport[]): string {
  if (reports.length === 0) return 'verified (no titles)\n';
  const blocks = reports.map((report) => {
    const lines: string[] = [
      `verified ${report.path}`,
      '  schema: ok (quick_check passed)',
      `  provisions: ${report.sections} sections + ${report.appendices} appendices (Title ${report.title})`,
      `  issue date: ${report.issueDate ?? 'none recorded'}`,
    ];
    if (report.receipt === 'match') {
      lines.push(
        `  corpus receipt: match — the recorded hash equals the receipt recomputed from the current Title ${report.title} rows`,
      );
    } else if (report.receipt === 'mismatch') {
      lines.push(
        '  corpus receipt: MISMATCH — the recorded receipt does not describe these rows',
        `    recorded:   ${report.recordedCorpusHash ?? ''}`,
        `    recomputed: ${report.recomputedCorpusHash}`,
      );
    } else {
      lines.push(
        '  corpus receipt: absent — the file records no corpus_hash, so the rows can be read but whether they are the ones a sync wrote cannot be concluded either way',
        `    recomputed from the current rows: ${report.recomputedCorpusHash}`,
      );
    }
    lines.push(`  note: ${CORPUS_RECEIPT_LIMIT}.`);
    return lines.join('\n');
  });
  return `${blocks.join('\n\n')}\n`;
}
