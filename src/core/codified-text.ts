import { readFileSync } from 'node:fs';
import { z } from 'zod';

/**
 * The notice that a provision is the CODIFIED text and another text may apply.
 *
 * Agencies change the FAR and DFARS through class deviations before the CFR
 * is amended, so a correct eCFR quote can be the wrong text for a given
 * solicitation (issue #439). The words, links and date live in
 * `codified-text-notices.json`, not in code: editing that file updates a
 * notice, and deleting its entry retires it. Nothing here fetches anything.
 */
export const codifiedTextNoticeSchema = z.object({
  text: z.string().min(1),
  /** The day the linked pages were last read by the person who edited the file. */
  checkedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  links: z
    .array(z.object({ label: z.string().min(1), url: z.string().regex(/^https:\/\//) }))
    .min(1),
});

export type CodifiedTextNotice = z.infer<typeof codifiedTextNoticeSchema>;

/** A notice, and the CFR chapter whose provisions carry it. */
const codifiedTextRuleSchema = codifiedTextNoticeSchema.extend({
  title: z.number().int().min(1).max(50),
  chapter: z.string().min(1),
});

export type CodifiedTextRule = z.infer<typeof codifiedTextRuleSchema>;

const noticeFileSchema = z.object({ notices: z.array(codifiedTextRuleSchema) });

/** Beside this module in `src/` and, once built, in `dist/` (scripts/copy-assets.mjs). */
const NOTICE_FILE = new URL('codified-text-notices.json', import.meta.url);

/**
 * Read the notices. A file that is missing or malformed throws: dropping the
 * notices silently would look the same as retiring them.
 */
export function loadCodifiedTextNotices(
  file: URL | string = NOTICE_FILE,
): readonly CodifiedTextRule[] {
  return noticeFileSchema.parse(JSON.parse(readFileSync(file, 'utf8'))).notices;
}

/**
 * The notice field for one provision, or no field at all when none applies.
 *
 * The chapter comes from the hierarchy path, not the part number: a
 * chapter-level appendix has no part.
 */
export function codifiedTextNoticeFor(
  rules: readonly CodifiedTextRule[],
  title: number,
  path: string,
): { codifiedTextNotice?: CodifiedTextNotice } {
  const levels = path.split('/');
  const rule = rules.find(
    (entry) => entry.title === title && levels.includes(`chapter:${entry.chapter}`),
  );
  if (rule === undefined) return {};
  const { text, checkedOn, links } = rule;
  return { codifiedTextNotice: { text, checkedOn, links } };
}

/** The notice on one line, for the terminal. */
export function formatCodifiedTextNotice(notice: CodifiedTextNotice): string {
  const links = notice.links.map(({ label, url }) => `${label}: ${url}`).join(' | ');
  return `Codified text: ${notice.text} ${links} (checked on ${notice.checkedOn})`;
}
