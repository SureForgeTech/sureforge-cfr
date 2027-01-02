import type { RetrievalQuery } from './queries.dev.js';

/**
 * CONTRACTOR question set (issue #441) — the fixed set half. The held-back
 * half lives in `queries.contractor-holdout.ts` on purpose: a separate
 * file, a separate export, never re-exported from here.
 *
 * ## DRAFT ANSWERS AWAITING REVIEW BY A PERSON
 *
 * Nothing in this file has been reviewed by a person, nothing in it has
 * been run against an index, and issue #441 requires that review before
 * any tuning starts. Every expectation below is the author's DRAFT answer,
 * `adjudication` is `'provisional'` on every entry for that reason, and the
 * offline test (`test/contractor-questions.test.ts`) checks the FORMAT
 * only — it never runs a question.
 *
 * ## How each answerable expectation was formed (2026-12-25)
 *
 * Every section named below was opened live at <https://www.ecfr.gov> and
 * its heading read, through the public versioner
 * (`/api/versioner/v1/full/<date>/title-<N>.xml?section=<citation>`), for
 * Titles 2, 32 and 48 ONLY. No citation was written from memory; a
 * candidate whose section could not be confirmed live was dropped rather
 * than kept. Sections that eCFR serves with a heading and no body of their
 * own (`48 CFR 19.602`, `48 CFR 32.009`) were replaced by the section that
 * carries the text (`19.601`, `32.009-1`).
 *
 * `sourceDate` is THE DATE OF THAT TEXT: `2026-12-22`, the
 * `up_to_date_as_of` value eCFR reports for Titles 2, 32 and 48 in
 * `/api/versioner/v1/titles.json` (read 2026-12-25) — the same value
 * `src/core/ecfr.ts` `getTitleSchedule` and a sync record as a title's
 * issue date. On that read the titles' `latest_issue_date` were 2026-12-18
 * (Title 2), 2026-12-17 (Title 32) and 2026-11-19 (Title 48).
 *
 * ## The quotes a person checks
 *
 * Every answerable entry carries `quotes`: one short exact quote per
 * expected section, in the same order as `expected`, taken from the live
 * text on 2026-12-26 (the text date is still 2026-12-22). The quote is
 * what a person reads to decide whether the section really answers the
 * question. Every quote, with an empty column for that decision, is listed
 * in `docs/research/contractor-question-set-review-2026-12-26.md`.
 *
 * A quote is a line of the section's BODY, never its heading: a heading
 * only names the section, so it cannot answer a question on its own. The
 * offline test checks that no quote starts with its own section number.
 *
 * ## Format
 *
 * The `RetrievalQuery` shape the frozen Title 38 sets use, plus `id`
 * (unique across BOTH contractor sets) and `topic` (one of the six topics
 * issue #441 names). Scoped entries carry `title`, so their expectations
 * are keyed `"<title>:<citation>"` and a hit in the wrong authority never
 * counts — the `MULTITITLE_QUERIES` convention. A no-answer entry is a
 * question the CFR does not answer (a fact about one company, an opinion, a
 * prediction or a market price): `category: 'no-answer'` and `expected: []`.
 *
 * The set is registered with the runner as the `contractor` set (see
 * `queriesFor` in `run.ts`) so the scored half can be evaluated later; the
 * held-back half is deliberately NOT registered, so no set name can run it.
 */

/** The six topics issue #441 requires this set to cover. */
export const CONTRACTOR_TOPICS = [
  'cybersecurity',
  'controlled-information',
  'small-business',
  'subcontracting',
  'cost',
  'grants',
] as const;

/** One of {@link CONTRACTOR_TOPICS}. */
export type ContractorTopic = (typeof CONTRACTOR_TOPICS)[number];

/** The eCFR text date every expectation in both contractor sets carries. */
export const CONTRACTOR_TEXT_DATE = '2026-12-22';

/** The marker both contractor fixture files must carry. */
export const CONTRACTOR_DRAFT_MARKER = 'DRAFT ANSWERS AWAITING REVIEW BY A PERSON';

/** A contractor question: the runner's shape plus an id and a topic. */
export interface ContractorQuestion extends RetrievalQuery {
  /** Unique across BOTH contractor sets (`cq-` here, `ch-` in the holdout). */
  readonly id: string;
  readonly topic: ContractorTopic;
  /**
   * One short exact quote per expected section, in the same order: the
   * words of the live text that support the answer, for a person to check.
   * A line of the section's body, never its heading. Empty for a no-answer
   * entry, which expects no provision.
   */
  readonly quotes: readonly string[];
}

export const CONTRACTOR_QUESTIONS: readonly ContractorQuestion[] = [
  // --- cybersecurity -----------------------------------------------------
  {
    id: 'cq-001',
    topic: 'cybersecurity',
    query: 'Which clause tells me how to keep federal contract information safe?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:52.204-21'],
    quotes: [
      'The Contractor shall apply the following basic safeguarding requirements and procedures to protect covered contractor information systems.',
    ],
    rationale:
      'FAR 52.204-21 Basic Safeguarding of Covered Contractor Information Systems, the clause 4.1903 inserts when a contractor system may hold federal contract information',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-002',
    topic: 'cybersecurity',
    query: 'Where does my contract say I have to report a cyber incident?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:252.204-7012'],
    quotes: ['Rapidly report means within 72 hours of discovery of any cyber incident.'],
    rationale:
      'DFARS 252.204-7012 Safeguarding Covered Defense Information and Cyber Incident Reporting, whose definitions set "rapidly report" at 72 hours of discovery',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-003',
    topic: 'cybersecurity',
    query: 'What does covered defense information mean?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:204.7301'],
    quotes: [
      'Covered defense information means unclassified controlled technical information or other information',
    ],
    rationale:
      'DFARS 204.7301 Definitions defines covered defense information for the safeguarding subpart (204.73)',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-004',
    topic: 'cybersecurity',
    query: 'How does DoD check that I met NIST SP 800-171?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:252.204-7020'],
    quotes: [
      'The Contractor shall provide access to its facilities, systems, and personnel necessary for the Government to conduct a Medium or High NIST SP 800-171 DoD Assessment',
    ],
    rationale:
      'DFARS 252.204-7020 NIST SP 800-171 DoD Assessment Requirements is the clause that defines the basic, medium and high assessments',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-005',
    topic: 'cybersecurity',
    query: 'Does my DoD contract have to meet CMMC?',
    category: 'natural-phrasing',
    title: 32,
    expected: ['32:170.3'],
    quotes: [
      'CMMC Program requirements apply to all DoD solicitations and contracts pursuant to which a defense contractor or subcontractor will process, store, or transmit FCI or CUI',
    ],
    rationale:
      '32 CFR 170.3 Applicability applies the part to all DoD contract and subcontract awardees that process, store or transmit FCI or CUI on contractor information systems',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-006',
    topic: 'cybersecurity',
    query: 'My contract names CMMC Level 2 — do I assess myself or get assessed?',
    category: 'natural-phrasing',
    title: 32,
    expected: ['32:170.16', '32:170.17'],
    quotes: [
      'Level 2 self-assessment. To comply with Level 2 self-assessment requirements, the OSA must meet the requirements detailed in paragraphs (a)(1) and (2) of this section.',
      'Level 2 certification assessment. To comply with Level 2 certification assessment requirements, the OSC must meet the requirements set forth in paragraphs (a)(1) and (2) of this section.',
    ],
    rationale:
      '32 CFR 170.16 is the Level 2 self-assessment and affirmation and 170.17 the Level 2 certification assessment; which one applies is what the question asks',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-007',
    topic: 'cybersecurity',
    query: 'Can I buy Huawei, ZTE, Hytera, Hikvision or Dahua gear on this contract?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:52.204-25'],
    quotes: [
      'Telecommunications equipment produced by Huawei Technologies Company or ZTE Corporation (or any subsidiary or affiliate of such entities)',
    ],
    rationale:
      'FAR 52.204-25 Prohibition on Contracting for Certain Telecommunications and Video Surveillance Services or Equipment',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-008',
    topic: 'cybersecurity',
    query: 'What does DoD policy say my company must do to protect covered defense information?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:204.7302'],
    quotes: [
      'Contractors and subcontractors are required to provide adequate security on all covered contractor information systems.',
    ],
    rationale:
      'DFARS 204.7302 Policy requires adequate security on covered contractor information systems, a current basic NIST SP 800-171 assessment at award and rapid incident reporting',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-009',
    topic: 'cybersecurity',
    query: "Which security rules apply to my company's cleared facility?",
    category: 'natural-phrasing',
    title: 32,
    expected: ['32:117.2'],
    quotes: [
      'All industrial, educational, commercial, or other non-USG entities granted access to classified information by the USG executive branch departments and agencies or by foreign governments.',
    ],
    rationale:
      '32 CFR 117.2 Applicability of the NISPOM rule covers non-USG entities granted access to classified information, including contractors safeguarding it through the contracting process',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-010',
    topic: 'cybersecurity',
    query: 'Which cybersecurity product should my company buy?',
    category: 'no-answer',
    expected: [],
    quotes: [],
    rationale:
      'a buying decision about a specific company; no provision of Titles 2, 32 or 48 names a product a contractor must purchase',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },

  // --- controlled information --------------------------------------------
  {
    id: 'cq-011',
    topic: 'controlled-information',
    query: 'CUI',
    category: 'abbreviation',
    title: 32,
    expected: ['32:2002.4'],
    quotes: [
      'Controlled Unclassified Information (CUI) is information the Government creates or possesses, or that an entity creates or possesses for or on behalf of the Government',
    ],
    rationale:
      'the acronym a contractor types; 32 CFR 2002.4 Definitions paragraph (h) defines Controlled Unclassified Information',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-012',
    topic: 'controlled-information',
    query: 'How do I mark a document as CUI?',
    category: 'natural-phrasing',
    title: 32,
    expected: ['32:2002.20'],
    quotes: [
      'CUI markings listed in the CUI Registry are the only markings authorized to designate unclassified information requiring safeguarding or dissemination controls.',
    ],
    rationale:
      '32 CFR 2002.20 Marking: the only markings authorized to designate CUI are the ones in the CUI Registry',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-013',
    topic: 'controlled-information',
    query: 'Who is allowed to look at CUI?',
    category: 'natural-phrasing',
    title: 32,
    expected: ['32:2002.16'],
    quotes: [
      'Agencies should disseminate and permit access to CUI, provided such access or dissemination: (i) Abides by the laws, regulations, or Government-wide policies that established the CUI category or subcategory',
    ],
    rationale:
      '32 CFR 2002.16 Accessing and disseminating states the general policy on who may be given access to CUI and under what limits',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-014',
    topic: 'controlled-information',
    query: 'Do I have to train my staff on CUI?',
    category: 'natural-phrasing',
    title: 32,
    expected: ['32:2002.30'],
    quotes: [
      'personnel who have access to CUI receive training on designating CUI, relevant CUI categories and subcategories, the CUI Registry, associated markings, and applicable safeguarding',
    ],
    rationale:
      '32 CFR 2002.30 Education and training requires that personnel who have access to CUI receive training on designating it and on the Registry',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-015',
    topic: 'controlled-information',
    query: 'What does federal contract information mean?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:4.1901'],
    quotes: [
      'Federal contract information means information, not intended for public release, that is provided by or generated for the Government under a contract',
    ],
    rationale:
      'FAR 4.1901 Definitions defines federal contract information for the safeguarding subpart',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-016',
    topic: 'controlled-information',
    query: 'When can the CUI marking come off a document?',
    category: 'natural-phrasing',
    title: 32,
    expected: ['32:2002.18'],
    quotes: [
      'Agencies should decontrol as soon as practicable any CUI designated by their agency that no longer requires safeguarding or dissemination controls',
    ],
    rationale:
      '32 CFR 2002.18 Decontrolling gives the conditions on which CUI stops being controlled',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-017',
    topic: 'controlled-information',
    query: 'How much CUI does my company have right now?',
    category: 'no-answer',
    expected: [],
    quotes: [],
    rationale:
      'a fact about one company that only that company can count; the CUI rules say how information is handled, not what any contractor holds',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },

  // --- small business -----------------------------------------------------
  {
    id: 'cq-018',
    topic: 'small-business',
    query: 'What does the FAR say about small business participation?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:19.201'],
    quotes: [
      'It is the policy of the Government to provide maximum practicable opportunities in its acquisitions to small business, veteran-owned small business, service-disabled veteran-owned small business, HUBZone small business',
    ],
    rationale:
      'FAR 19.201 General policy states the policy of maximum practicable opportunities for small business and the other small business categories',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-019',
    topic: 'small-business',
    query: "How do I tell the government I'm a small business?",
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:52.219-1'],
    quotes: [
      '(c) Representations. (1) The offeror represents as part of its offer that— (i) It □ is, □ is not a small business concern',
    ],
    rationale:
      'FAR 52.219-1 Small Business Program Representations is the provision that collects the representations',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-020',
    topic: 'small-business',
    query: 'When does the government have to set the requirement aside for small business?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:19.502-2'],
    quotes: [
      'acquisition of supplies or services that has an anticipated dollar value above the micro-purchase threshold, but not over the simplified acquisition threshold, shall be set aside for small business',
    ],
    rationale:
      'FAR 19.502-2 Total small business set-asides: above the micro-purchase threshold and up to the simplified acquisition threshold a set-aside is required unless there is no reasonable expectation of two or more competitive small business offers',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-021',
    topic: 'small-business',
    query: 'Can someone protest my small business status?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:19.302'],
    quotes: [
      'An offeror, the contracting officer, SBA, or another interested party may protest the small business representation of an offeror in a specific offer for a contract.',
    ],
    rationale:
      'FAR 19.302 Protesting a small business representation or rerepresentation lets an offeror, the contracting officer, SBA or another interested party protest',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-022',
    topic: 'small-business',
    query: 'Where does the FAR say how small is small?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:19.102'],
    quotes: ['SBA establishes small business size standards on an industry-by-industry basis.'],
    rationale:
      'FAR 19.102 Small business size standards and NAICS codes says SBA sets them by industry and that they live at 13 CFR 121.201 — the standards themselves are outside Titles 2, 32 and 48',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-023',
    topic: 'small-business',
    query: 'What is a Certificate of Competency and when does my company get one?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:19.601'],
    quotes: [
      'A contracting officer shall, upon determining an apparent successful small business offeror to be nonresponsible, refer that small business to the SBA for a possible COC',
    ],
    rationale:
      'FAR 19.601 General defines the COC and requires the contracting officer to refer an apparently successful small business offeror found nonresponsible to SBA',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-024',
    topic: 'small-business',
    query: 'Will my company still be small next year?',
    category: 'no-answer',
    expected: [],
    quotes: [],
    rationale:
      'a prediction about one company; size status is determined against SBA standards at the time of a representation, not forecast by any provision',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },

  // --- subcontracting -----------------------------------------------------
  {
    id: 'cq-025',
    topic: 'subcontracting',
    query: 'Do I have to write a small business subcontracting plan?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:19.702'],
    quotes: [
      'expected to exceed $900,000 ($2 million for construction) and that has subcontracting possibilities, shall require the apparently successful offeror to submit an acceptable subcontracting plan',
    ],
    rationale:
      'FAR 19.702 Statutory requirements sets when a subcontracting plan is required, including the $900,000 negotiated-acquisition threshold with subcontracting possibilities',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-026',
    topic: 'subcontracting',
    query: 'What has to be in my subcontracting plan?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:19.704'],
    quotes: [
      'Separate percentage goals for using small business (including ANCs and Indian tribes), veteran-owned small business, service-disabled veteran-owned small business, HUBZone small business',
    ],
    rationale:
      'FAR 19.704 Subcontracting plan requirements lists the contents, starting with separate percentage goals for each small business category',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-027',
    topic: 'subcontracting',
    query: '52.219-9',
    category: 'bare-citation',
    title: 48,
    expected: ['48:52.219-9'],
    quotes: [
      'As prescribed in 19.708(b), insert the following clause: Small Business Subcontracting Plan',
    ],
    rationale:
      'the clause number a contractor pastes in; FAR 52.219-9 Small Business Subcontracting Plan is the clause itself',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-028',
    topic: 'subcontracting',
    query: 'Which clause makes me give small businesses a shot at my subcontracts?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:52.219-8'],
    quotes: [
      'shall have the maximum practicable opportunity to participate in performing contracts let by any Federal agency, including contracts and subcontracts',
    ],
    rationale:
      'FAR 52.219-8 Utilization of Small Business Concerns carries the policy that small business concerns get the maximum practicable opportunity to participate, including in subcontracts',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-029',
    topic: 'subcontracting',
    query: "What happens if I don't meet my subcontracting goals?",
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:19.705-7', '48:52.219-16'],
    quotes: [
      'The fact that the contractor failed to meet its subcontracting goals does not, in and of itself, constitute a failure to make a good faith effort',
      'the Contractor shall pay the Government liquidated damages in an amount stated',
    ],
    rationale:
      'FAR 19.705-7 Compliance with the subcontracting plan says liquidated damages are paid when the good faith effort fails, and 52.219-16 is the clause that imposes them',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-030',
    topic: 'subcontracting',
    query: 'Do I have to pay my small business subcontractor fast?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:32.009-1'],
    quotes: [
      'the prime contractor agrees to make payments to the small business subcontractor within 15 days of receiving the accelerated payment from the Government',
    ],
    rationale:
      'FAR 32.009-1 General sets the accelerated-payment goal of 15 days after a proper invoice to small business contractors and to primes that pay their small business subcontractors within 15 days',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-031',
    topic: 'subcontracting',
    query: 'Which of my subcontractors will pass their next audit?',
    category: 'no-answer',
    expected: [],
    quotes: [],
    rationale:
      'a prediction about other companies; the FAR sets flow-down and reporting duties, not the outcome of an audit nobody has run',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },

  // --- cost ---------------------------------------------------------------
  {
    id: 'cq-032',
    topic: 'cost',
    query: 'What costs can I charge to the government?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:31.201-2'],
    quotes: [
      'A cost is allowable only when the cost complies with all of the following requirements',
    ],
    rationale:
      'FAR 31.201-2 Determining allowability lists the requirements a cost must meet — reasonableness, allocability, CAS/GAAP, the contract and the subpart limits',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-033',
    topic: 'cost',
    query: 'How do I know if a cost is reasonable?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:31.201-3'],
    quotes: [
      'A cost is reasonable if, in its nature and amount, it does not exceed that which would be incurred by a prudent person in the conduct of competitive business.',
    ],
    rationale:
      'FAR 31.201-3 Determining reasonableness: a cost is reasonable if it does not exceed what a prudent person would incur in competitive business',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-034',
    topic: 'cost',
    query: 'Can I charge airfare and hotels?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:31.205-46'],
    quotes: [
      'Costs incurred by contractor personnel on official company business are allowable, subject to the limitations contained in this subsection.',
    ],
    rationale:
      'FAR 31.205-46 Travel costs makes transportation, lodging, meals and incidental expenses allowable for official company business, subject to its limitations',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-035',
    topic: 'cost',
    query: 'Can I charge the interest on my line of credit?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:31.205-20'],
    quotes: [
      'Interest on borrowings (however represented), bond discounts, costs of financing and refinancing capital (net worth plus long-term liabilities)',
    ],
    rationale:
      'FAR 31.205-20 Interest and other financial costs makes interest on borrowings unallowable, with stated exceptions',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-036',
    topic: 'cost',
    query: 'Are fines and penalties an allowable cost?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:31.205-15'],
    quotes: [
      'Costs of fines and penalties resulting from violations of, or failure of the contractor to comply with, Federal, State, local, or foreign laws and regulations, are unallowable',
    ],
    rationale:
      'FAR 31.205-15 Fines, penalties, and mischarging costs makes them unallowable except when incurred under specific contract terms or written contracting-officer instructions',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-037',
    topic: 'cost',
    query: 'What are indirect costs and how do I charge them?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:31.203'],
    quotes: [
      'indirect costs are those remaining to be allocated to intermediate or two or more final cost objectives',
    ],
    rationale:
      'FAR 31.203 Indirect costs defines them as the costs remaining after direct costs are charged and sets how they are allocated',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-038',
    topic: 'cost',
    query: 'When do I have to give the government certified cost or pricing data?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:15.403-4'],
    quotes: [
      'The contracting officer shall obtain certified cost or pricing data only if the contracting officer concludes that none of the exceptions in 15.403-1(b) applies.',
    ],
    rationale:
      'FAR 15.403-4 Requiring certified cost or pricing data says the contracting officer obtains it only when no exception in 15.403-1(b) applies',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-039',
    topic: 'cost',
    query: 'Do the Cost Accounting Standards apply to my company?',
    category: 'natural-phrasing',
    title: 48,
    expected: ['48:9903.201-1'],
    quotes: [
      'Negotiated contracts not exempt in accordance with 9903.201-1(b) shall be subject to CAS.',
    ],
    rationale:
      'FAR Appendix 9903.201-1 CAS applicability gives the rules for deciding whether a proposed contract or subcontract is exempt from CAS',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-040',
    topic: 'cost',
    query: 'How much will my company get paid for this contract?',
    category: 'no-answer',
    expected: [],
    quotes: [],
    rationale:
      'a fact about one award; the cost rules say which costs may be charged, not what any particular contract pays',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },

  // --- grants (Title 2) ---------------------------------------------------
  {
    id: 'cq-041',
    topic: 'grants',
    query: 'What rules decide whether my grant costs are allowable?',
    category: 'natural-phrasing',
    title: 2,
    expected: ['2:200.403'],
    quotes: [
      'Except where otherwise authorized by statute, costs must meet the following criteria to be allowable under Federal awards',
    ],
    rationale:
      '2 CFR 200.403 Factors affecting allowability of costs: necessary and reasonable, allocable, within the award limits, consistent and adequately documented',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-042',
    topic: 'grants',
    query: 'When do I have to tell the government about fraud on my grant?',
    category: 'natural-phrasing',
    title: 2,
    expected: ['2:200.113'],
    quotes: [
      'whenever, in connection with the Federal award (including any activities or subawards thereunder), it has credible evidence of the commission of a violation of Federal criminal law involving fraud',
    ],
    rationale:
      '2 CFR 200.113 Mandatory disclosures requires prompt disclosure on credible evidence of specified federal criminal law violations connected to the award',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-043',
    topic: 'grants',
    query: 'How long do I have to keep my grant records?',
    category: 'natural-phrasing',
    title: 2,
    expected: ['2:200.334'],
    quotes: [
      'The recipient and subrecipient must retain all Federal award records for three years from the date of submission of their final financial report.',
    ],
    rationale:
      '2 CFR 200.334 Record retention requirements: three years from submission of the final financial report, with the stated extensions',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-044',
    topic: 'grants',
    query: 'Can I get an advance payment on my grant money?',
    category: 'natural-phrasing',
    title: 2,
    expected: ['2:200.305'],
    quotes: [
      'The recipient or subrecipient must be paid in advance, provided it maintains or demonstrates the willingness to maintain both written procedures',
    ],
    rationale:
      '2 CFR 200.305 Federal payment covers advance payments, which must be limited to the minimum amounts needed and timed to immediate cash requirements',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-045',
    topic: 'grants',
    query: 'Do I have to have a single audit?',
    category: 'natural-phrasing',
    title: 2,
    expected: ['2:200.501'],
    quotes: [
      "A non-Federal entity that expends $1,000,000 or more during the non-Federal entity's fiscal year in Federal awards must have a single or program-specific audit",
    ],
    rationale:
      '2 CFR 200.501 Audit requirements requires a single or program-specific audit at the $1,000,000 expenditure threshold',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-046',
    topic: 'grants',
    query: 'Can I use grant money to buy equipment?',
    category: 'natural-phrasing',
    title: 2,
    expected: ['2:200.439'],
    quotes: [
      'Capital expenditures for general purpose equipment, buildings, and land are allowable as direct costs, but only with the prior written approval of the Federal agency or pass-through entity.',
    ],
    rationale:
      '2 CFR 200.439 Equipment and other capital expenditures states the allowability rules for equipment and capital expenditures under an award',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
  {
    id: 'cq-047',
    topic: 'grants',
    query: 'Will my grant application be funded?',
    category: 'no-answer',
    expected: [],
    quotes: [],
    rationale:
      'an award decision about one application; the uniform guidance governs how awards are administered, not whether a proposal is chosen',
    sourceDate: CONTRACTOR_TEXT_DATE,
    adjudication: 'provisional',
  },
];
