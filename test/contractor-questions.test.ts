import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CONTRACTOR_DRAFT_MARKER,
  CONTRACTOR_QUESTIONS,
  CONTRACTOR_TEXT_DATE,
  CONTRACTOR_TOPICS,
  type ContractorQuestion,
  type ContractorTopic,
} from './fixtures/retrieval/queries.contractor.js';
import { CONTRACTOR_HOLDOUT_QUESTIONS } from './fixtures/retrieval/queries.contractor-holdout.js';
import { queriesFor } from './fixtures/retrieval/run.js';

/**
 * The FORMAT of issue #441's contractor question set, offline.
 *
 * This test reads the two fixture files and checks what the issue asks for
 * in a fixed set: the counts, unique ids, the six topics, citations that
 * are valid in Titles 2, 32 and 48 only, and a held-back half that is kept
 * separate from the rest. It never runs a question, never opens the network
 * and never asserts that an expectation is legally correct — the answers are
 * DRAFT ANSWERS AWAITING REVIEW BY A PERSON, and that review (issue #441)
 * happens before any tuning.
 *
 * The citations themselves were confirmed against the live text at
 * https://www.ecfr.gov when the fixtures were written (2026-12-25, text
 * date 2026-12-22), and the quotes that go with them were copied from that
 * live text on 2026-12-26; this test only checks their SHAPE, so it stays
 * offline. The quotes and the empty reviewer column in
 * docs/research/contractor-question-set-review-2026-12-26.md are the
 * person's review, still to be done.
 */

const ALL: readonly ContractorQuestion[] = [
  ...CONTRACTOR_QUESTIONS,
  ...CONTRACTOR_HOLDOUT_QUESTIONS,
];

/** The titles issue #441 scopes the set to. */
const CONTRACTOR_TITLES = [2, 32, 48] as const;

/** `200.403` — a CFR section with no suffix. */
const SECTION_CITATION = /^\d{1,4}\.\d{1,4}$/;

/** `52.204-21`, `19.502-2`, `9903.201-1` — a CFR section with a suffix. */
const SECTION_CITATION_WITH_SUFFIX = /^\d{1,4}\.\d{1,4}-[0-9A-Za-z.]+$/;

/** `2026-12-22`. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The id prefixes each half of the set owns. */
const MAIN_ID = /^cq-\d{3}$/;
const HELD_BACK_ID = /^ch-\d{3}$/;

const MAIN_SOURCE = readFileSync(
  new URL('./fixtures/retrieval/queries.contractor.ts', import.meta.url),
  'utf8',
);
const HELD_BACK_SOURCE = readFileSync(
  new URL('./fixtures/retrieval/queries.contractor-holdout.ts', import.meta.url),
  'utf8',
);

/** An expectation is answerable exactly when it names at least one provision. */
function isAnswerable(question: ContractorQuestion): boolean {
  return question.expected.length > 0;
}

describe('the contractor question set (issue #441)', () => {
  it('holds at least 40 fixed questions and at least 10 held back for the final score', () => {
    expect(CONTRACTOR_QUESTIONS.length).toBeGreaterThanOrEqual(40);
    expect(CONTRACTOR_HOLDOUT_QUESTIONS.length).toBeGreaterThanOrEqual(10);
    // "at least 40, WITH at least 10 more held back": the two halves sum
    // to more than either floor on its own.
    expect(ALL.length).toBeGreaterThanOrEqual(50);
  });

  it('carries several questions the CFR does not answer, marked as no-answer', () => {
    const mainNoAnswer = CONTRACTOR_QUESTIONS.filter((q) => !isAnswerable(q));
    const allNoAnswer = ALL.filter((q) => !isAnswerable(q));
    expect(mainNoAnswer.length).toBeGreaterThanOrEqual(4);
    expect(allNoAnswer.length).toBeGreaterThanOrEqual(6);
    for (const question of allNoAnswer) {
      expect(question.category, `${question.id} must be labelled no-answer`).toBe('no-answer');
      expect(question.expected, `${question.id} must expect nothing`).toEqual([]);
    }
  });

  it('gives every question a unique id, and each half owns its own prefix', () => {
    const ids = ALL.map((question) => question.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const question of CONTRACTOR_QUESTIONS) {
      expect(question.id, `${question.id} must be a main-set id`).toMatch(MAIN_ID);
    }
    for (const question of CONTRACTOR_HOLDOUT_QUESTIONS) {
      expect(question.id, `${question.id} must be a held-back id`).toMatch(HELD_BACK_ID);
    }
  });

  it('covers the six topics issue #441 names', () => {
    const topics = new Set<ContractorTopic>(ALL.map((question) => question.topic));
    for (const topic of CONTRACTOR_TOPICS) {
      expect(topics.has(topic), `no question covers ${topic}`).toBe(true);
    }
    // The fixed set alone must carry every topic: the held-back half may
    // not be what makes a topic present.
    const mainTopics = new Set<ContractorTopic>(CONTRACTOR_QUESTIONS.map((q) => q.topic));
    for (const topic of CONTRACTOR_TOPICS) {
      expect(mainTopics.has(topic), `no fixed-set question covers ${topic}`).toBe(true);
    }
    for (const question of ALL) {
      expect(CONTRACTOR_TOPICS, `${question.id} has an unknown topic`).toContain(question.topic);
    }
  });

  it('scopes every answerable question to Title 2, 32 or 48', () => {
    const answerable = ALL.filter(isAnswerable);
    expect(answerable.length).toBeGreaterThan(0);
    const titlesSeen = new Set<number>();
    for (const question of answerable) {
      const { title } = question;
      expect(title, `${question.id} must name the title its answer lives in`).toBeDefined();
      if (title === undefined) continue;
      expect(CONTRACTOR_TITLES, `${question.id} must be in Title 2, 32 or 48`).toContain(title);
      titlesSeen.add(title);
      expect(
        question.category,
        `${question.id} answers a question, so it is not no-answer`,
      ).not.toBe('no-answer');
      for (const key of question.expected) {
        const citation = key.slice(`${title}:`.length);
        // Scoped keys (`48:52.204-21`), so a hit in the wrong authority
        // never counts — the MULTITITLE_QUERIES convention.
        expect(key, `${question.id} expected key must be "<title>:<citation>"`).toBe(
          `${title}:${citation}`,
        );
        const wellFormed =
          SECTION_CITATION.test(citation) || SECTION_CITATION_WITH_SUFFIX.test(citation);
        expect(wellFormed, `${question.id} has a malformed citation: ${citation}`).toBe(true);
      }
    }
    for (const title of CONTRACTOR_TITLES) {
      expect(titlesSeen.has(title), `no answerable question cites Title ${title}`).toBe(true);
    }
    const mainTitles = new Set(CONTRACTOR_QUESTIONS.filter(isAnswerable).map((q) => q.title));
    for (const title of CONTRACTOR_TITLES) {
      expect(mainTitles.has(title), `no fixed-set answerable question cites Title ${title}`).toBe(
        true,
      );
    }
  });

  it('records the date of the text on every question', () => {
    for (const question of ALL) {
      expect(question.sourceDate, `${question.id} must carry the text date`).toBe(
        CONTRACTOR_TEXT_DATE,
      );
      expect(question.sourceDate, `${question.id} text date must be an ISO date`).toMatch(ISO_DATE);
    }
  });

  it('marks the whole set as draft answers awaiting review by a person', () => {
    for (const question of ALL) {
      // 'provisional' is the runner's own word for an expectation nobody
      // has adjudicated — which is exactly what the marker says.
      expect(question.adjudication, `${question.id} must stay provisional`).toBe('provisional');
      expect(question.rationale.trim().length, `${question.id} needs a rationale`).toBeGreaterThan(
        0,
      );
      expect(question.query.trim().length, `${question.id} needs a question`).toBeGreaterThan(0);
    }
    expect(MAIN_SOURCE).toContain(CONTRACTOR_DRAFT_MARKER);
    expect(HELD_BACK_SOURCE).toContain(CONTRACTOR_DRAFT_MARKER);
  });

  it('keeps the held-back questions separate from the rest', () => {
    // Different arrays, different files, different id prefixes, no shared
    // question text — and no runner set name can reach the held-back half.
    expect(CONTRACTOR_HOLDOUT_QUESTIONS).not.toBe(CONTRACTOR_QUESTIONS);
    const mainIds = new Set(CONTRACTOR_QUESTIONS.map((q) => q.id));
    const heldBackIds = new Set(CONTRACTOR_HOLDOUT_QUESTIONS.map((q) => q.id));
    for (const id of heldBackIds)
      expect(mainIds.has(id), `${id} appears in both halves`).toBe(false);
    const mainQueries = new Set(CONTRACTOR_QUESTIONS.map((q) => q.query));
    for (const question of CONTRACTOR_HOLDOUT_QUESTIONS) {
      expect(mainQueries.has(question.query), `"${question.query}" appears in both halves`).toBe(
        false,
      );
    }
    // The loader resolves the scored half only.
    expect(queriesFor('contractor')).toBe(CONTRACTOR_QUESTIONS);
    const loadedQueries = new Set(queriesFor('contractor').map((q) => q.query));
    for (const question of CONTRACTOR_HOLDOUT_QUESTIONS) {
      expect(loadedQueries.has(question.query), `the loader reaches "${question.query}"`).toBe(
        false,
      );
    }
  });
  it('gives every answer its own quote and the date of the text', () => {
    for (const question of ALL) {
      if (!isAnswerable(question)) {
        expect(question.quotes, `${question.id} expects nothing, so it quotes nothing`).toEqual([]);
        continue;
      }
      expect(question.quotes.length, `${question.id} needs one quote per expected section`).toBe(
        question.expected.length,
      );
      for (const [index, quote] of question.quotes.entries()) {
        expect(
          quote.trim().length,
          `${question.id} needs a quote for ${question.expected[index]}`,
        ).toBeGreaterThan(0);
        const words = quote.trim().split(/\s+/).length;
        expect(words, `${question.id} quote is ${words} words, keep it under 30`).toBeLessThan(30);
      }
      expect(question.sourceDate, `${question.id} must carry the text date`).toBe(
        CONTRACTOR_TEXT_DATE,
      );
    }
  });

  it('keeps every quote off the heading of its own section', () => {
    for (const question of ALL) {
      for (const [index, quote] of question.quotes.entries()) {
        const key = question.expected[index];
        if (key === undefined) continue;
        const citation = key.slice(key.indexOf(':') + 1);
        // A quote is a line of the section's BODY. A heading names the
        // section and nothing else, so a quote that starts with its own
        // section number is the heading, and it cannot answer the question
        // on its own.
        expect(
          quote.startsWith(citation),
          `${question.id} quote starts with its own section number ${citation}`,
        ).toBe(false);
      }
    }
  });

  it('asks no question twice', () => {
    const asked = new Map<string, string>();
    for (const question of ALL) {
      const key = question.query.trim().toLowerCase();
      expect(asked.has(key), `"${question.query}" is asked twice`).toBe(false);
      asked.set(key, question.id);
    }
  });

  it('lists every question in the review document, with an empty reviewer column', () => {
    const document = readFileSync(
      new URL('../docs/research/contractor-question-set-review-2026-12-26.md', import.meta.url),
      'utf8',
    );
    expect(document).toContain(CONTRACTOR_DRAFT_MARKER);
    const rows = document
      .split('\n')
      .filter((line) => line.startsWith('| `cq-') || line.startsWith('| `ch-'));
    expect(rows.length).toBe(ALL.length);
    for (const question of ALL) {
      const row = rows.find((line) => line.startsWith(`| \`${question.id}\` |`));
      expect(row, `${question.id} is missing from the review document`).toBeDefined();
      // '', id, question, expected section, quote, reviewer, ''
      const cells = (row ?? '').split('|').map((cell) => cell.trim());
      expect(cells.length).toBe(7);
      expect(cells[2], `${question.id} question text differs in the document`).toBe(question.query);
      expect(cells[5], `${question.id} must leave the reviewer column empty`).toBe('');
      for (const quote of question.quotes) {
        expect(cells[4], `${question.id} must carry its quote in the document`).toContain(quote);
      }
    }
  });
});
