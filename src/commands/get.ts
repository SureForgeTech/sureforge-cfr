import { servingTitle, type AppConfig } from '../config.js';
import { formatCodifiedTextNotice } from '../core/codified-text.js';
import { openDemoStore } from '../core/demo-data.js';
import { CFRService, type SectionDetail } from '../core/service.js';
import { Store } from '../core/store.js';
import type { Logger } from '../logger.js';
import { createEcfrApi, ensureIndex, withChosenTitles } from './ensure-index.js';

export type GetFormat = 'md' | 'text' | 'json';

export interface GetCommandOptions {
  readonly title?: number | undefined;
  readonly demo?: boolean | undefined;
}

export interface FormatGetOptions {
  readonly format?: GetFormat | undefined;
  readonly refs?: boolean | undefined;
  readonly citedBy?: boolean | undefined;
}

/** `cfr-free get <citation>` — read one indexed CFR provision offline. */
export async function runGetCommand(
  config: AppConfig,
  logger: Logger,
  citation: string,
  options: GetCommandOptions = {},
): Promise<SectionDetail> {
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
    return service.getSection(citation, options.title);
  } finally {
    store.close();
  }
}

function appendRefsLines(lines: string[], section: SectionDetail, md: boolean): void {
  lines.push('', md ? '## References' : 'References:');
  if (section.references.length === 0 && section.crossReferences.length === 0) {
    lines.push('- None');
    return;
  }
  for (const ref of section.references) {
    lines.push(`- § ${ref.citation}${ref.available ? '' : ' (not in this copy)'}`);
  }
  for (const cross of section.crossReferences) {
    lines.push(
      `- ${cross.title} CFR ${cross.citation}${cross.available ? '' : ' (not in this copy)'}`,
    );
  }
}

function appendCitedByLines(lines: string[], section: SectionDetail, md: boolean): void {
  lines.push('', md ? '## Cited by' : 'Cited by:');
  if (section.citedBy.length === 0) {
    lines.push('- None');
    return;
  }
  for (const back of section.citedBy) {
    lines.push(`- ${section.title} CFR § ${back}`);
  }
}

/** Format a single provision for terminal output or piping. */
export function formatGetSection(section: SectionDetail, options: FormatGetOptions = {}): string {
  const format = options.format ?? 'md';
  if (format === 'json') return `${JSON.stringify(section, null, 2)}\n`;

  const md = format === 'md';
  const citeLabel =
    section.kind === 'appendix'
      ? `${section.title} CFR ${section.citation}`
      : `${section.title} CFR § ${section.citation}`;
  const header = `${citeLabel} — ${section.heading}`;
  const lines: string[] = [
    md ? `# ${header}` : header,
    `Issue date: ${section.issueDate} | Path: ${section.path}`,
  ];
  if (section.demo === true) {
    lines.push(
      'Warning: demo material — curated excerpts, some complete provisions and some abbreviated; verify against the current eCFR',
    );
  }
  if (section.sourceUrlAtIndexDate !== null) {
    lines.push(`Source: ${section.sourceUrlAtIndexDate}`);
  } else if (section.sourceUrlGap !== null) {
    lines.push(`Source: ${section.sourceUrlGap}`);
  }
  if (section.notice !== null) lines.push(`Notice: ${section.notice}`);
  if (section.codifiedTextNotice !== undefined) {
    lines.push(formatCodifiedTextNotice(section.codifiedTextNotice));
  }
  lines.push('', md ? section.markdown : section.text);

  if (options.refs === true) appendRefsLines(lines, section, md);
  if (options.citedBy === true) appendCitedByLines(lines, section, md);
  return `${lines.join('\n')}\n`;
}
