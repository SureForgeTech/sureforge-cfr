import {
  CHANGE_LIST_CAP,
  corpusHash,
  diffHashes,
  hashContent,
  type SyncChanges,
} from './changes.js';
import type { Logger } from '../logger.js';
import type { EcfrApi } from './ecfr.js';
import { TITLE_38 } from './ecfr.js';
import { DEFAULT_TITLE, type Store } from './store.js';
import { countNodes, parseStructure, type StructureNode } from './structure.js';
import { IMAGE_MARKER_PREFIX, parseTitleXml, type RawSection } from './xml.js';
import { VERSION } from '../version.js';

/**
 * Full index build: resolve the issue date, pull structure + full-title XML,
 * parse, then atomically replace the title's slice of the store contents in
 * one transaction. Title 38 is the default authority and the only title the
 * legacy global meta keys describe; every title additionally gets its own
 * `title.<N>.*` meta keys.
 */

/** Bump when the parsing contract changes (recorded in `meta`).
 *  v2: numeric character references (`&#xA7;` → §) are now decoded. */
export const PARSER_VERSION = '2';

/** Raised when a sync cannot produce a usable index. */
export class SyncError extends Error {
  override readonly name = 'SyncError';
}

export interface SyncDeps {
  readonly ecfr: EcfrApi;
  readonly store: Store;
  readonly logger: Logger;
  /** The CFR title to sync (default {@link TITLE_38}). */
  readonly title?: number;
}

export interface SyncReport {
  /** The CFR title this report describes (default {@link TITLE_38}). */
  readonly title: number;
  readonly issueDate: string;
  readonly sections: number;
  readonly appendices: number;
  readonly durationMs: number;
  /** Provision-level delta versus the previous index (counts only). */
  readonly changes: { readonly changed: number; readonly added: number; readonly removed: number };
  /**
   * Provisions whose text carries at least one "image content not included"
   * marker (review finding P1-01). These provisions are NOT textually
   * complete: their eCFR graphics (the rating tables) are absent and are
   * flagged in place, so a matching section count never implies complete
   * textual coverage.
   */
  readonly imageContentSections: number;
  /**
   * Provisions eCFR publishes more than once under one citation within a
   * title (Title 14's SFARs are the measured case) whose collapsed copies
   * were byte-identical to the kept row. Nothing was dropped: every unique
   * citation's full text is in the index exactly once.
   */
  readonly collapsedDuplicates: number;
  /**
   * Rows re-keyed with a part scope because one citation named different
   * texts in different parts (measured: Title 14's SFAR No. 97, Title 47's
   * Alphabetical Index). Both authorities stay reachable; neither was
   * silently preferred.
   */
  readonly partDisambiguated: number;
  /**
   * The corpus receipt: sha256 over every provision's (citation,
   * content-hash) pair — content = text + heading, the change-diff unit
   * (SPEC §4). Together with the issue date it identifies the provisions
   * the index was rebuilt from, so two retrieval runs are comparable only
   * when their receipts agree.
   */
  readonly corpusHash: string;
}

/**
 * Count the provisions that carry at least one image marker. The marker is
 * emitted by the parser, so the count is derived from the parsed corpus —
 * never guessed.
 */
function countImageContentSections(sections: readonly RawSection[]): number {
  let count = 0;
  for (const section of sections) {
    if (section.text.includes(IMAGE_MARKER_PREFIX)) count += 1;
  }
  return count;
}

function countKinds(sections: readonly RawSection[]): { sections: number; appendices: number } {
  let sectionCount = 0;
  let appendixCount = 0;
  for (const section of sections) {
    if (section.kind === 'appendix') appendixCount += 1;
    else sectionCount += 1;
  }
  return { sections: sectionCount, appendices: appendixCount };
}

/**
 * Resolve provisions eCFR publishes more than once under one citation
 * within a title. The store keys rows by (title, citation), so a repeated
 * citation must be resolved before the rebuild. Two measured shapes:
 *
 * - Title 14's Special Federal Aviation Regulations: the full SFAR text
 *   appears once (part 91) and several other parts carry an identical
 *   editorial-note stub ("For the text of SFAR No. 97, see part 91 of this
 *   chapter"). Byte-identical repeats collapse — the content lives in the
 *   index exactly once, nothing is dropped.
 * - Title 14's SFAR 97 and Title 47's "Alphabetical Index" also repeat
 *   under one citation with DIFFERENT texts — each distinct text in a
 *   different part. The part scopes the citation: every distinct text in
 *   such a group is keyed `citation (part N)`, so both authorities stay
 *   reachable and neither is silently preferred; repeats that are
 *   identical only because they share a part collapse into the count as
 *   elsewhere, so parsed and stored rows always reconcile. A citation that
 *   names different texts within the SAME part is refused: which one a
 *   reader wanted is a human decision, not a silent pick.
 *
 * Part and path are part of a copy's identity: eCFR's SFAR stubs are
 * byte-identical across parts, and collapsing them anyway would stamp the
 * kept row with one part while listParts and part filters insist on the
 * others (review finding F5). Shared by sync and the point-in-time readers
 * (diff/redline/historical) so every surface resolves one citation the same
 * way (review finding F6).
 */
export function resolveDuplicateCitations(
  parsed: readonly RawSection[],
  options: { title: number; logger?: Logger },
): { sections: RawSection[]; collapsed: number; disambiguated: number } {
  const groups = new Map<string, RawSection[]>();
  for (const section of parsed) {
    const group = groups.get(section.citation);
    if (group === undefined) groups.set(section.citation, [section]);
    else group.push(section);
  }
  const sections: RawSection[] = [];
  let collapsed = 0;
  let disambiguated = 0;
  for (const [citation, group] of groups) {
    const resolved = resolveCitationGroup(citation, group, options);
    sections.push(...resolved.sections);
    collapsed += resolved.collapsed;
    disambiguated += resolved.disambiguated;
  }
  return { sections, collapsed, disambiguated };
}

/** Resolve one citation's group: identical copies collapse, different
 * texts in different parts re-key with a part scope. */
function resolveCitationGroup(
  citation: string,
  group: readonly RawSection[],
  options: { title: number; logger?: Logger },
): { sections: RawSection[]; collapsed: number; disambiguated: number } {
  const { title, logger } = options;
  const distinct = new Map<string, RawSection>();
  for (const section of group) {
    const identity = JSON.stringify([
      section.kind,
      section.heading,
      section.text,
      section.markdown,
      section.part,
      section.path,
    ]);
    if (!distinct.has(identity)) distinct.set(identity, section);
  }
  const collapsed = group.length - distinct.size;
  if (distinct.size === 1) {
    const kept = group[0];
    if (kept === undefined) return { sections: [], collapsed: 0, disambiguated: 0 };
    if (group.length > 1) {
      logger?.info('duplicate citation collapsed', { title, citation });
    }
    return { sections: [kept], collapsed, disambiguated: 0 };
  }
  // The citation names different texts: disambiguate by part.
  const byPart = new Map<string, RawSection>();
  for (const section of distinct.values()) {
    const part = section.part;
    if (part === null || part.length === 0) {
      throw new SyncError(
        `citation "${citation}" names different texts in title ${title} and carries no part to scope them`,
      );
    }
    const scoped = `${citation} (part ${part})`;
    const clash = byPart.get(scoped);
    if (clash !== undefined) {
      throw new SyncError(
        `citation "${citation}" names different texts within part ${part} of title ${title}`,
      );
    }
    byPart.set(scoped, section);
  }
  const sections: RawSection[] = [];
  for (const [scoped, section] of byPart) {
    sections.push({ ...section, citation: scoped });
    logger?.info('duplicate citation disambiguated by part', {
      title,
      citation: scoped,
    });
  }
  return { sections, collapsed, disambiguated: sections.length };
}

function verifyAgainstStructure(
  sections: readonly RawSection[],
  structure: StructureNode,
  logger: Logger,
  title: number,
): { expectedSections: number; expectedAppendices: number } {
  const expectedSections = countNodes(structure, 'section');
  const expectedAppendices = countNodes(structure, 'appendix');
  const actual = countKinds(sections);
  if (actual.sections !== expectedSections || actual.appendices !== expectedAppendices) {
    logger.warn('parsed counts differ from structure tree', {
      title,
      // The same counts in words, for a log that is read rather than parsed.
      detail:
        `indexed ${actual.sections} sections and ${actual.appendices} appendices, ` +
        `eCFR lists ${expectedSections} and ${expectedAppendices}`,
      expectedSections,
      actualSections: actual.sections,
      expectedAppendices,
      actualAppendices: actual.appendices,
    });
  }
  // Expected counts are persisted so later readers can detect drift (delivery log §13).
  return { expectedSections, expectedAppendices };
}

/**
 * Derive the provision-level change report from the baseline snapshot.
 *
 * Runs INSIDE the rebuild transaction (see `Store.replaceTitleWithBaseline`):
 * every input here must come from that in-transaction snapshot or from OUR
 * own freshly parsed sections — nothing may be read before BEGIN IMMEDIATE,
 * or a concurrent sync could commit its own index in between and the report
 * would describe a baseline this sync never replaced.
 */
function buildChanges(input: {
  readonly previousIssueDate: string | null;
  readonly previousParser: string | null;
  readonly oldHashes: ReadonlyMap<string, string>;
  readonly newHashes: ReadonlyMap<string, string>;
  readonly issueDate: string;
}): SyncChanges {
  const { previousIssueDate, previousParser, oldHashes, newHashes, issueDate } = input;
  const baseline = oldHashes.size === 0;
  const diff = diffHashes(oldHashes, newHashes);
  return baseline
    ? {
        fromIssueDate: null,
        toIssueDate: issueDate,
        changed: 0,
        added: 0,
        removed: 0,
        changedCitations: [],
        addedCitations: [],
        removedCitations: [],
        baseline: true,
        parserChanged: false,
        recordedAt: new Date().toISOString(),
      }
    : {
        fromIssueDate: previousIssueDate,
        toIssueDate: issueDate,
        changed: diff.changed.length,
        added: diff.added.length,
        removed: diff.removed.length,
        changedCitations: diff.changed.slice(0, CHANGE_LIST_CAP),
        addedCitations: diff.added.slice(0, CHANGE_LIST_CAP),
        removedCitations: diff.removed.slice(0, CHANGE_LIST_CAP),
        baseline: false,
        parserChanged: previousParser !== PARSER_VERSION,
        recordedAt: new Date().toISOString(),
      };
}

/**
 * Authority notes captured at parse time, aggregated per part/subpart
 * into meta entries (issue #399): the read path derives statutory
 * authority from these texts plus each section's own Authority block.
 * Distinct texts for one scope join with a newline. The rebuild clears
 * this title's authority keys before upserting fresh ones
 * (store.replaceScoped), so a removed note cannot linger.
 */
function collectAuthorityMeta(
  sections: readonly RawSection[],
  title: number,
): Record<string, string> {
  const partAuthorities = new Map<string, Set<string>>();
  const subpartAuthorities = new Map<string, Set<string>>();
  for (const section of sections) {
    if (section.partAuthority !== undefined && section.part !== null) {
      const set = partAuthorities.get(section.part) ?? new Set<string>();
      set.add(section.partAuthority);
      partAuthorities.set(section.part, set);
    }
    if (
      section.subpartAuthority !== undefined &&
      section.part !== null &&
      section.subpart !== null
    ) {
      const key = `${section.part}.${section.subpart}`;
      const set = subpartAuthorities.get(key) ?? new Set<string>();
      set.add(section.subpartAuthority);
      subpartAuthorities.set(key, set);
    }
  }
  const meta: Record<string, string> = {};
  for (const [part, texts] of partAuthorities) {
    meta[`title.${title}.part_authority.${part}`] = [...texts].join('\n');
  }
  for (const [key, texts] of subpartAuthorities) {
    meta[`title.${title}.subpart_authority.${key}`] = [...texts].join('\n');
  }
  return meta;
}

/** Whether a title's rows are as many as the structure they were checked against. */
function holdsEverySection(store: Store, title: number): boolean {
  const recorded = (key: string): string | null => store.getMeta(`title.${title}.${key}`);
  const appendices = recorded('appendices_count');
  if (appendices === null || appendices !== recorded('structure_expected_appendices')) return false;
  const sections = store.countSections(title) - Number(appendices);
  return sections > 0 && String(sections) === recorded('structure_expected_sections');
}

/**
 * Renew a title's freshness without downloading it, when eCFR has published
 * nothing for it since the revision held here.
 *
 * Only rows this same version built qualify: another version may store more
 * for the same text. The rows must also be as many as eCFR's structure lists,
 * because a document that came incomplete may be whole by now. A change
 * published on the very date held may have come after the download, so an
 * equal date needs one too. Returns false when the title needs a full sync.
 */
export function renewIfUnchanged(
  store: Store,
  title: number,
  latestIssueDate: string | undefined,
): boolean {
  const heldIssueDate = store.getMeta(`title.${title}.issue_date`);
  if (latestIssueDate === undefined || heldIssueDate === null) return false;
  if (latestIssueDate >= heldIssueDate || !holdsEverySection(store, title)) return false;
  if (store.getMeta(`title.${title}.built_with`) !== VERSION) return false;
  store.renewSyncedAt(title, new Date().toISOString());
  return true;
}

/** Build (or rebuild) one title's slice of the local index from live eCFR data. */
export async function syncIndex(deps: SyncDeps): Promise<SyncReport> {
  const startedAt = Date.now();
  const { ecfr, store, logger } = deps;
  const title = deps.title ?? TITLE_38;

  logger.info('resolving eCFR issue date', { title });
  const schedule = await ecfr.getTitleSchedule(title);
  const issueDate = schedule.upToDateAsOf;

  logger.info('fetching title structure', { title, issueDate });
  const structureRaw = await ecfr.getStructureJson(issueDate, title);
  const structure = parseStructure(structureRaw);

  logger.info('fetching full title XML', { title, issueDate });
  const xml = await ecfr.getFullTitleXml(issueDate, title);

  const { sections, collapsed, disambiguated } = resolveDuplicateCitations(parseTitleXml(xml), {
    title,
    logger,
  });
  if (sections.length === 0) {
    throw new SyncError(
      `parsed zero sections for title ${title} — eCFR XML format may have changed (see docs/SPEC.md §3)`,
    );
  }
  const expected = verifyAgainstStructure(sections, structure, logger, title);
  const counts = countKinds(sections);
  const imageContentSections = countImageContentSections(sections);

  // newHashes for the diff: computed from OUR own parsed XML, so it is safe
  // to do outside the transaction (~2 970 sha256 hashes — real CPU time we
  // must not hold the write lock for). The rebuild transaction below then
  // only snapshots the outgoing slice and swaps rows.
  const newHashes = new Map<string, string>();
  for (const section of sections) {
    // Text AND heading — a retitled provision with an unchanged body is a
    // change (see hashContent).
    newHashes.set(section.citation, hashContent(section.text, section.heading));
  }

  // Every title carries its own `title.<N>.*` meta keys; Title 38 ALSO keeps
  // the legacy global keys (`issue_date`, `structure_json`, counts,
  // `corpus_hash`, `last_changes`) that the existing read surfaces
  // (service.status, MCP index_status, /health) still read. A Title 32 sync
  // therefore never stomps the global keys a Title 38 reader depends on.
  const meta: Record<string, string> = {
    [`title.${title}.issue_date`]: issueDate,
    [`title.${title}.synced_at`]: new Date().toISOString(),
    [`title.${title}.appendices_count`]: String(counts.appendices),
    // Provisions whose eCFR graphics are NOT included (P1-01): persisted so
    // a later reader can tell the index is not textually complete.
    [`title.${title}.image_content_sections`]: String(imageContentSections),
    [`title.${title}.structure_expected_sections`]: String(expected.expectedSections),
    [`title.${title}.structure_expected_appendices`]: String(expected.expectedAppendices),
    [`title.${title}.structure_json`]: JSON.stringify(structureRaw),
    [`title.${title}.parser_version`]: PARSER_VERSION,
    [`title.${title}.built_with`]: VERSION,
    // The report commits atomically with the index it describes (batch-4
    // R4): filled from the in-transaction snapshot below, BEFORE the meta
    // upserts run — so it still rides the SAME rebuild COMMIT.
  };
  if (title === DEFAULT_TITLE) {
    Object.assign(meta, {
      issue_date: issueDate,
      synced_at: meta[`title.${title}.synced_at`],
      appendices_count: String(counts.appendices),
      image_content_sections: String(imageContentSections),
      structure_expected_sections: String(expected.expectedSections),
      structure_expected_appendices: String(expected.expectedAppendices),
      structure_json: JSON.stringify(structureRaw),
      parser_version: PARSER_VERSION,
    });
  }

  // The corpus receipt (SPEC §4): a sha256 over the whole corpus's
  // per-provision content hashes. Per title: one receipt describes one
  // authority's corpus, so a Title 32 rebuild moves only `title.32.corpus_hash`.
  // Title 38 additionally keeps the legacy global receipt its readers use.
  // Both ride the SAME meta object the rebuild upserts, so this rebuild path
  // cannot commit rows without the receipts that describe them.
  Object.assign(meta, collectAuthorityMeta(sections, title));

  const titleCorpusHash = corpusHash(newHashes);
  meta[`title.${title}.corpus_hash`] = titleCorpusHash;
  if (title === DEFAULT_TITLE) {
    meta.corpus_hash = titleCorpusHash;
  }

  // The baseline snapshot (previous issue date, previous parser, outgoing
  // text hashes) is taken INSIDE the rebuild transaction by the callback,
  // scoped to THIS title: between a pre-transaction snapshot and
  // BEGIN IMMEDIATE a second `cfr-free update` could commit its own index,
  // making this report describe a baseline we never actually replaced
  // (scout #3 / batch-5 R3) — and a sibling title's rows are never this
  // title's added/removed baseline.
  const changes: SyncChanges = store.replaceTitleWithBaseline(
    title,
    sections,
    issueDate,
    meta,
    (snapshot) => {
      const oldHashes = snapshot.snapshotTextHashes(title);
      // First sync after the per-title keys arrived may face an index whose
      // only record is the legacy global pair — read it as Title 38's
      // baseline so the change report keeps its continuity.
      const legacy = title === DEFAULT_TITLE;
      const built = buildChanges({
        previousIssueDate:
          snapshot.getMeta(`title.${title}.issue_date`) ??
          (legacy ? snapshot.getMeta('issue_date') : null),
        previousParser:
          snapshot.getMeta(`title.${title}.parser_version`) ??
          (legacy ? snapshot.getMeta('parser_version') : null),
        oldHashes: oldHashes.size > 0 ? oldHashes : new Map<string, string>(),
        newHashes,
        issueDate,
      });
      const serialized = JSON.stringify(built);
      meta[`title.${title}.last_changes`] = serialized;
      if (legacy) meta.last_changes = serialized;
      return built;
    },
  );

  const report: SyncReport = {
    title,
    issueDate,
    sections: counts.sections,
    appendices: counts.appendices,
    durationMs: Date.now() - startedAt,
    changes: { changed: changes.changed, added: changes.added, removed: changes.removed },
    imageContentSections,
    collapsedDuplicates: collapsed,
    partDisambiguated: disambiguated,
    corpusHash: titleCorpusHash,
  };
  logger.info('index rebuilt', { ...report });
  return report;
}
