import { CONTRACTOR_TEXT_DATE, type ContractorQuestion } from './queries.contractor.js';

/**
 * CONTRACTOR HELD-BACK query set (issue #441): at least ten questions used
 * ONLY for the final score, kept out of `queries.contractor.ts`, out of
 * `queriesFor` in `run.ts`, and out of every development run.
 *
 * ## DRAFT ANSWERS AWAITING REVIEW BY A PERSON
 *
 * Same status as the main set — unreviewed and unrun — and it stays that
 * way until the person's review of the main set and the final scoring step
 * on issue #441. Do not tune on it, do not iterate against it, and do not
 * run it while search is being tuned: its job is to say whether a change
 * developed against the main set generalizes.
 *
 * Every answerable expectation was confirmed the same way as the main set
 * (opened live at <https://www.ecfr.gov> for Titles 2, 32 and 48 only,
 * heading read, `sourceDate` = the date of that text); no citation came
 * from memory and unconfirmed candidates were dropped.
 *
 * `id`s are `ch-` prefixed and `query` strings do not overlap the main
 * set, so `test/contractor-questions.test.ts` can prove the two sets are
 * disjoint.
 */

/**
 * The held-back half of the contractor question set (issue #441).
 *
 * SEPARATE from `CONTRACTOR_QUESTIONS` on purpose: a different file, a
 * different export, a different id prefix, no shared query text, and no
 * runner set name resolves to it.
 */
export const CONTRACTOR_HOLDOUT_QUESTIONS: readonly ContractorQuestion[] = [
  // --- cybersecurity -----------------------------------------------------
  {
    id: 'ch-001',
    topic: 'cybersecurity',
    query: 'What notice will I get about my NIST SP 800-171 assessment?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:252.204-7019'],
    rationale:
      'DFARS 252.204-7019 Notice of NIST SP 800-171 DoD Assessment Requirements is the provision that tells the offeror which assessment the Government will run',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'ch-002',
    topic: 'cybersecurity',
    query: 'Which CMMC assessor should my company hire?',
    category: 'no-answer',
    expected: [],
    rationale:
      'a vendor choice about one company; 32 CFR part 170 accredits assessors and sets what they assess, it does not tell a contractor which one to pick',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },

  // --- controlled information --------------------------------------------
  {
    id: 'ch-003',
    topic: 'controlled-information',
    query: 'Where does the government list the CUI categories?',
    category: 'natural-phrasing',
    title: 32,
    expected: ['32:2002.12'],
    rationale:
      '32 CFR 2002.12 CUI categories and subcategories: the categories and subcategories are the exclusive designations for information handled under safeguarding or dissemination controls',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'ch-004',
    topic: 'controlled-information',
    query: 'Does my company have an open CUI spill right now?',
    category: 'no-answer',
    expected: [],
    rationale:
      'a fact about one company that only that company knows; the rules describe how to handle and decontrol CUI, not what has happened at a given contractor',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },

  // --- small business -----------------------------------------------------
  {
    id: 'ch-005',
    topic: 'small-business',
    query: 'When do I have to update my small business representation?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:19.301-2'],
    rationale:
      'FAR 19.301-2 Rerepresentation by a contractor that represented its status as a small business concern covers when a rerepresentation is required, including on long-term contracts',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'ch-006',
    topic: 'small-business',
    query: 'Can the government set aside only part of a requirement for small business?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:19.502-3'],
    rationale:
      'FAR 19.502-3 Partial set-asides of contracts other than multiple-award contracts covers dividing an acquisition into portions for exclusive small business participation',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },

  // --- subcontracting -----------------------------------------------------
  {
    id: 'ch-007',
    topic: 'subcontracting',
    query: 'Can I subcontract with a firm that has been debarred?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:52.209-6'],
    rationale:
      'FAR 52.209-6 Protecting the Government’s Interest When Subcontracting With Contractors Debarred, Suspended, Proposed for Debarment, or Voluntarily Excluded is the clause that governs it',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'ch-008',
    topic: 'subcontracting',
    query: 'Which of my subcontractors is the cheapest?',
    category: 'no-answer',
    expected: [],
    rationale:
      'a price comparison between specific vendors; no provision of Titles 2, 32 or 48 prices another company’s work',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },

  // --- cost ---------------------------------------------------------------
  {
    id: 'ch-009',
    topic: 'cost',
    query: 'Can I charge the cost of writing my proposal?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:31.205-18'],
    rationale:
      'FAR 31.205-18 Independent research and development and bid and proposal costs makes B&P costs allowable as indirect expenses to the extent they are allocable and reasonable',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'ch-010',
    topic: 'cost',
    query: 'Do I have to file a Cost Accounting Standards Disclosure Statement?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:9903.202-1'],
    rationale:
      'FAR 9903.202-1 General requirements: a Disclosure Statement describes a contractor’s cost accounting practices and is not required for a small business concern or for non-CAS-covered work',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },

  // --- grants (Title 2) ---------------------------------------------------
  {
    id: 'ch-011',
    topic: 'grants',
    query: 'Can my grant pay for a team dinner or a prize?',
    category: 'natural-phrasing',
    title: 2,
    expected: ['2:200.438'],
    rationale:
      '2 CFR 200.438 Entertainment and prizes: entertainment costs are unallowable unless they have a specific and direct programmatic purpose in the award, prizes are allowable on that same condition',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'ch-012',
    topic: 'grants',
    query: 'How much money will my organization actually receive?',
    category: 'no-answer',
    expected: [],
    rationale:
      'a fact about one award; the uniform guidance says how funds are paid and reported, not the amount any applicant is awarded',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
];
