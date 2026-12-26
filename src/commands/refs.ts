import { servingTitle, type AppConfig } from '../config.js';
import { openDemoStore } from '../core/demo-data.js';
import { CFRService, type CrossTitleReference, type SectionDetail } from '../core/service.js';
import type { StatutoryAuthority } from '../core/statutory.js';
import { Store } from '../core/store.js';
import type { Logger } from '../logger.js';
import { createEcfrApi, ensureIndex, withChosenTitles } from './ensure-index.js';

export interface CitationGraphSummary {
  readonly title: number;
  readonly citation: string;
  readonly kind: 'section' | 'appendix';
  readonly heading: string;
  readonly issueDate: string;
  readonly demo: boolean;
  /** The read's own warning: a stale index, or titles that an untitled citation may also match. */
  readonly notice: string | null;
  readonly outgoing: {
    readonly sameTitle: ReadonlyArray<{ readonly citation: string; readonly available: boolean }>;
    readonly crossTitle: ReadonlyArray<CrossTitleReference>;
  };
  readonly incoming: {
    readonly citedBy: ReadonlyArray<string>;
    readonly support: {
      readonly subjectGroup: number;
      readonly part: number;
      readonly total: number;
    };
  };
  readonly statutoryAuthority: ReadonlyArray<StatutoryAuthority>;
}

export interface RefsCommandOptions {
  readonly title?: number | undefined;
  readonly demo?: boolean | undefined;
}

/** Build a citation graph summary from a resolved {@link SectionDetail}. */
export function buildCitationGraph(section: SectionDetail): CitationGraphSummary {
  return {
    title: section.title,
    citation: section.citation,
    kind: section.kind,
    heading: section.heading,
    issueDate: section.issueDate,
    demo: section.demo,
    notice: section.notice,
    outgoing: {
      sameTitle: section.references,
      crossTitle: section.crossReferences,
    },
    incoming: {
      citedBy: section.citedBy,
      support: section.citationSupport,
    },
    statutoryAuthority: section.statutoryAuthority,
  };
}

/** `cfr-free refs <citation>` — show outgoing, cross-title, incoming, and statutory links. */
export async function runRefsCommand(
  config: AppConfig,
  logger: Logger,
  citation: string,
  options: RefsCommandOptions = {},
): Promise<CitationGraphSummary> {
  const store =
    options.demo === true
      ? openDemoStore()
      : Store.open(config.indexPath, { allowSchemaUpgrade: true });
  try {
    if (options.demo !== true) {
      await ensureIndex(store, config, logger);
    }
    const service = new CFRService(store, config.maxAgeDays, createEcfrApi(), logger, {
      statusTitle: servingTitle(withChosenTitles(store, config).titles),
      demo: options.demo === true,
    });
    return buildCitationGraph(service.getSection(citation, options.title));
  } finally {
    store.close();
  }
}

function appendOutgoing(lines: string[], graph: CitationGraphSummary): void {
  const { sameTitle, crossTitle } = graph.outgoing;
  lines.push(
    `Outgoing references (${sameTitle.length} same-title, ${crossTitle.length} cross-title):`,
  );
  if (sameTitle.length === 0 && crossTitle.length === 0) {
    lines.push('  (none)');
    return;
  }
  for (const ref of sameTitle) {
    lines.push(
      `  -> ${graph.title} CFR § ${ref.citation}${ref.available ? '' : ' (not in this copy)'}`,
    );
  }
  for (const cross of crossTitle) {
    const note = cross.available ? '' : ` (not in this copy — Title ${cross.title})`;
    lines.push(`  -> ${cross.title} CFR § ${cross.citation}${note}`);
  }
}

function appendIncoming(lines: string[], graph: CitationGraphSummary): void {
  const { citedBy, support } = graph.incoming;
  lines.push(
    `Incoming citations (${citedBy.length}; support: total=${support.total}, part=${support.part}, group=${support.subjectGroup}):`,
  );
  if (citedBy.length === 0) {
    lines.push('  (none)');
    return;
  }
  for (const back of citedBy) {
    lines.push(`  <- ${graph.title} CFR § ${back}`);
  }
}

function appendAuthority(lines: string[], graph: CitationGraphSummary): void {
  lines.push(`Statutory authority (${graph.statutoryAuthority.length}):`);
  if (graph.statutoryAuthority.length === 0) {
    lines.push('  (none)');
    return;
  }
  for (const auth of graph.statutoryAuthority) {
    const suffix = auth.url !== null ? ` — ${auth.url}` : '';
    lines.push(`  [${auth.scope}] ${auth.uscTitle} U.S.C. ${auth.uscSection}${suffix}`);
  }
}

/** Format a citation graph summary for terminal display. */
export function formatRefsGraph(graph: CitationGraphSummary): string {
  const citeLabel =
    graph.kind === 'appendix'
      ? `${graph.title} CFR ${graph.citation}`
      : `${graph.title} CFR § ${graph.citation}`;
  const lines: string[] = [`${citeLabel} — ${graph.heading} (as of ${graph.issueDate})`];
  if (graph.demo) {
    lines.push(
      'Warning: demo material — curated excerpts, some complete provisions and some abbreviated; verify against the current eCFR',
    );
  }
  if (graph.notice !== null) lines.push(`Notice: ${graph.notice}`);
  appendOutgoing(lines, graph);
  appendIncoming(lines, graph);
  appendAuthority(lines, graph);
  return `${lines.join('\n')}\n`;
}
