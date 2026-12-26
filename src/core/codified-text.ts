import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** True for a day that exists: 2026-13-45 has the right shape and is not one. */
function isCalendarDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** True for a complete https address: a reader is sent to it, so "https://" alone will not do. */
function isWebAddress(value: string): boolean {
  if (/\s/.test(value) || !URL.canParse(value)) return false;
  const { protocol, hostname, username } = new URL(value);
  return protocol === 'https:' && hostname.includes('.') && username === '';
}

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
  checkedOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isCalendarDate, 'is not a calendar date'),
  links: z
    .array(
      z.object({
        label: z.string().min(1),
        url: z
          .string()
          .regex(/^https:\/\//)
          .refine(isWebAddress, 'is not a complete https address'),
      }),
    )
    .min(1),
});

export type CodifiedTextNotice = z.infer<typeof codifiedTextNoticeSchema>;

/** How the eCFR writes a chapter: `1` in Title 48, `I` in most titles, `101` in Title 41. */
const CHAPTER_RE = /^(?:[1-9]\d{0,2}|[IVXLCDM]+)$/;

/**
 * A notice, and the CFR chapter whose provisions carry it. A chapter written
 * another way (`01`, or `I` in Title 48) would match nothing and look retired.
 */
const codifiedTextRuleSchema = codifiedTextNoticeSchema
  .extend({
    title: z.number().int().min(1).max(50),
    chapter: z.string().regex(CHAPTER_RE, 'is not a chapter as the eCFR writes it'),
  })
  .refine(({ title, chapter }) => title !== 48 || /^\d/.test(chapter), {
    path: ['chapter'],
    message: 'Title 48 numbers its chapters 1, 2, 3',
  });

export type CodifiedTextRule = z.infer<typeof codifiedTextRuleSchema>;

const noticeFileSchema = z.object({
  // Only the first match is ever shown, so a second entry for the same
  // chapter would be an edit that silently does nothing.
  notices: z.array(codifiedTextRuleSchema).superRefine((rules, context) => {
    const seen = new Set<string>();
    for (const [index, { title, chapter }] of rules.entries()) {
      const key = `Title ${title} chapter ${chapter}`;
      if (seen.has(key)) {
        context.addIssue({ code: 'custom', path: [index], message: `repeats ${key}` });
      }
      seen.add(key);
    }
  }),
});

/** Beside this module in `src/` and, once built, in `dist/` (scripts/copy-assets.mjs). */
const NOTICE_FILE = new URL('codified-text-notices.json', import.meta.url);

/** What is wrong with the file, each fault with its place in it. */
function faultIn(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join('; ');
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Read the notices. A file that is missing or malformed throws, and the
 * message names the file and the fault: dropping the notices silently would
 * look the same as retiring them.
 */
export function loadCodifiedTextNotices(
  file: URL | string = NOTICE_FILE,
): readonly CodifiedTextRule[] {
  try {
    return noticeFileSchema.parse(JSON.parse(readFileSync(file, 'utf8'))).notices;
  } catch (error) {
    const name = file instanceof URL ? fileURLToPath(file) : file;
    throw new Error(`cannot use the notice file ${name}: ${faultIn(error)}`, { cause: error });
  }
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
