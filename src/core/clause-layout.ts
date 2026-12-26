/**
 * The two lists that say what the reader understands.
 *
 * Both are short, exact, and written down in docs/SPEC.md §3. The reader does
 * not look for words that signal trouble: it looks for the shapes it knows.
 * A heading that is not on the neutral list, and a column whose header is not
 * on the harmless list, are understood only by a person.
 */

/**
 * The headings that say nothing about the clauses under them. A heading is
 * neutral only when its whole text is one of these, or when it is a label
 * (see LABEL_RE) followed by one of them.
 */
const NEUTRAL_NAMES: readonly string[] = [
  'clauses',
  'provisions',
  'contract clauses',
  'applicable clauses',
  'attachments',
  'the following clauses are incorporated by reference',
  'the following provisions are incorporated by reference',
  'the following clauses are incorporated by reference into this contract',
  'the following provisions are incorporated by reference into this contract',
];

/**
 * A label that says which part of the document a heading names: a section of
 * the solicitation, a part of the FAR or of its supplements, or the name of
 * the regulation itself. A heading that is only a label says nothing about the
 * clauses under it.
 */
const LABEL_RE =
  /^(?:section [a-m](?![a-z])|(?:d?fars? )part (?:[ivx]+|\d{1,3})(?!\w)|d?fars?(?!\w))/;

/** What a column header says the column holds. */
export type HeaderRole = 'number' | 'title' | 'date';

/**
 * The column headers the reader understands, and what each of them says the
 * column holds. Every other header names a column the reader cannot read, so
 * the rows of that table go to a person.
 */
const HEADER_ROLES: Readonly<Record<string, HeaderRole>> = {
  number: 'number',
  no: 'number',
  clause: 'number',
  'clause no': 'number',
  'clause number': 'number',
  provision: 'number',
  'provision no': 'number',
  'provision number': 'number',
  title: 'title',
  'clause title': 'title',
  name: 'title',
  date: 'date',
  'effective date': 'date',
  'date effective': 'date',
  'month/year': 'date',
  'month and year': 'date',
};

/**
 * The text of a heading or of a column header, as the reader reads it: no
 * Markdown marks, no colon at the end, one kind of dash, and small letters.
 */
export function plainShape(text: string): string {
  return text
    .replace(/^[#\s]+/, '')
    .replace(/\s+$/, '')
    .replace(/[:\uFF1A]\s*$/, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * True when the heading says nothing about the clauses under it: its whole
 * text is one of the neutral names, or a label and one of them.
 */
export function neutralHeading(text: string): boolean {
  const whole = plainShape(text);
  if (whole === '') return false;
  const label = LABEL_RE.exec(whole);
  if (label === null) return NEUTRAL_NAMES.includes(whole);
  const rest = whole
    .slice(label[0].length)
    .replace(/^[\s:.-]+/, '')
    .trim();
  // A heading that is only a label names a part of the document and no more.
  return rest === '' || NEUTRAL_NAMES.includes(rest);
}

/**
 * What the column named by this header holds, or null when the reader does not
 * know the column. The header may end in a dot or a colon.
 */
export function headerRole(cell: string): HeaderRole | null {
  const whole = plainShape(cell)
    .replace(/[.:]+$/, '')
    .trim();
  return HEADER_ROLES[whole] ?? null;
}
