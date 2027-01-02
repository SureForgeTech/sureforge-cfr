import type { EcfrApi } from './ecfr.js';
import { ServiceError } from './errors.js';
import { HttpError } from './http-client.js';
import { DEFAULT_TITLE } from './titles.js';

/**
 * The point-in-time floor this tool REPORTS for every title.
 *
 * eCFR's point-in-time archive coverage is NOT uniform across titles:
 * some titles carry revisions dated before this date and others do not.
 * So this is the floor THIS TOOL reports — measured on the serving title
 * (2026-10-20) — and not a claim about what eCFR serves for every title.
 * NO CUTOFF IS APPLIED: a date before the floor is read whenever eCFR
 * still serves it, and the floor only chooses the WORDING of the error a
 * 404 produces. A date before it that eCFR does not serve is the
 * reader's date, not a service failure, and is reported as a usage error.
 */
export const ARCHIVE_FLOOR = '2017-01-01';

/**
 * How long a dated read waits, all attempts together, for an eCFR that does
 * not answer. Someone is waiting on these reads: `historical`, `diff` and
 * `redline`, on the CLI, the HTTP API and MCP. The index sync is not one of
 * them and keeps the full retries.
 */
export const DATED_READ_NO_ANSWER_BUDGET_MS = 15_000;

/**
 * Fetch the full title XML, turning eCFR's "no revision for this date"
 * into the usage error it is.
 *
 * A date before the archive is a bad ARGUMENT, not a missing provision:
 * it must exit 2 (usage) and answer 400, not 1 (a service failure a
 * script would retry forever) and 500. The same wording serves the CLI,
 * the HTTP API and the MCP tool, so the reader is told which of their
 * dates is the problem.
 *
 * This lives apart from `historical.ts` because `diff` and `redline` need
 * it too, and they sit below `historical` in the module graph.
 */
export async function fetchFullTitleXml(
  ecfr: EcfrApi,
  date: string,
  title: number = DEFAULT_TITLE,
): Promise<string> {
  try {
    return await ecfr.getFullTitleXml(date, title, {
      noAnswerBudgetMs: DATED_READ_NO_ANSWER_BUDGET_MS,
    });
  } catch (error) {
    // An `instanceof` check, not a cast (CR-22): `HttpError` declares
    // `readonly status: number | undefined`, so the cast would silently read
    // `undefined` from any other error that happens to carry a `status`
    // property — and a non-404 upstream failure would then be swallowed into
    // a usage error about the reader's date.
    const status = error instanceof HttpError ? error.status : undefined;
    if (status !== 404) throw error;
    // Two different mistakes share one upstream answer: a date before the
    // archive, and a date inside it that simply has no revision (a
    // calendar edge such as 2025-02-29). Both are the reader's argument,
    // not a service failure — but only the first has the archive to blame.
    if (date < ARCHIVE_FLOOR) {
      throw new ServiceError(
        `eCFR serves no revision for ${date} — that date is before ${ARCHIVE_FLOOR}, the point-in-time archive floor this tool reports`,
        'invalid_input',
      );
    }
    throw new ServiceError(`eCFR serves no revision for ${date}`, 'invalid_input');
  }
}
