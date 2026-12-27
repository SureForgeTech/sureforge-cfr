import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  CliError,
  commandUsage,
  loadConfigForCommand,
  main,
  parseArgs,
  USAGE,
} from '../src/cli.js';
import { loadConfig } from '../src/config.js';
import { withChosenTitles } from '../src/commands/ensure-index.js';
import { Store } from '../src/core/store.js';
import type { FetchLike } from '../src/core/http-client.js';
import { EXIT } from '../src/exit-codes.js';
import type { Logger } from '../src/logger.js';
import { createTestLogger } from './helpers.js';

/**
 * `cfr-free update --preset contractor` (issue #441, slice A): one option
 * that chooses Titles 2, 32 and 48, through the same title parsing and
 * saved-choice path `CFR_TITLES=2,32,48` already uses.
 *
 * Everything here is offline: the eCFR routes are stubbed, and the two
 * failure paths are proven to fail BEFORE any fetch happens.
 */

/** The titles the stub eCFR's catalog names: more than the preset picks. */
const CATALOG = [2, 4, 32, 38, 48];

const ISSUE_DATE = '2026-11-06';

function structureFor(title: number): unknown {
  return {
    type: 'title',
    identifier: String(title),
    label: `Title ${title}`,
    children: [
      {
        type: 'chapter',
        identifier: 'I',
        label: 'Chapter I',
        children: [
          {
            type: 'part',
            identifier: '4',
            label: 'Part 4',
            children: [{ type: 'section', identifier: '4.125', label: '§ 4.125', children: [] }],
          },
        ],
      },
    ],
  };
}

function xmlFor(title: number): string {
  return (
    `<ECFR><DIV1 N="${title}" TYPE="TITLE"><HEAD>Title ${title}</HEAD>` +
    `<DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD>` +
    `<DIV5 N="4" TYPE="PART"><HEAD>Part 4</HEAD>` +
    `<DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 Provision for title ${title}.</HEAD>` +
    `<P>Body text for title ${title}.</P></DIV8></DIV5></DIV3></ECFR>`
  );
}

/**
 * A stub eCFR that answers EVERY title the catalog and the routes name, so
 * a sync of an unexpected title still succeeds and shows up in the output
 * instead of hiding behind a 404.
 */
function makeStubEcfr(): FetchLike {
  return async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/titles.json')) {
      return Response.json({
        titles: CATALOG.map((number) => ({
          number,
          name: `Title ${number}`,
          latest_issue_date: ISSUE_DATE,
          up_to_date_as_of: ISSUE_DATE,
          latest_amended_on: ISSUE_DATE,
        })),
      });
    }
    const matched = url.pathname.match(/title-(\d+)\.(?:json|xml)$/);
    const title = matched?.[1];
    if (title === undefined) return new Response('not found', { status: 404 });
    if (url.pathname.includes('/structure/')) return Response.json(structureFor(Number(title)));
    if (url.pathname.includes('/full/')) {
      return new Response(xmlFor(Number(title)), {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    }
    return new Response('not found', { status: 404 });
  };
}

function makeIo(
  env: NodeJS.ProcessEnv,
  logger: Logger = createTestLogger(),
): { out: string[]; err: string[]; io: Parameters<typeof main>[1] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: { out: (chunk) => out.push(chunk), err: (chunk) => err.push(chunk), env, logger },
  };
}

/** A fetch that fails the test if anything reaches for the network. */
function noNetwork(): FetchLike {
  return async () => {
    throw new Error('this test must not reach the network');
  };
}

/** The titles a sync run printed, in the order it printed them. */
function syncedTitles(printed: string): string[] {
  return [...printed.matchAll(/title (\d+): synced/g)].map((match) => match[1] as string);
}

/** The sync lines without their duration, so two runs can be compared. */
function withoutDurations(printed: string): string {
  return printed.replace(/\d+ ms/g, 'N ms');
}

function withTempIndex(run: (indexPath: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-contractor-setup-'));
  return run(path.join(dir, 'index.sqlite')).finally(() =>
    rmSync(dir, { recursive: true, force: true }),
  );
}

describe('update --preset', () => {
  it('resolves to exactly the CFR_TITLES=2,32,48 configuration', () => {
    const parsed = parseArgs(['update', '--preset', 'contractor']);
    expect(parsed).toEqual({ command: 'update', preset: 'contractor' });
    // The attached form parses to the same command.
    expect(parseArgs(['update', '--preset=contractor'])).toEqual({
      command: 'update',
      preset: 'contractor',
    });
    // Same result as the variable: the whole config, not only the titles,
    // so the sync scope, `titlesUnset` and the saved choice follow one path.
    expect(loadConfigForCommand({}, parsed)).toEqual(loadConfig({ CFR_TITLES: '2,32,48' }));
    // The old name for update takes the option too.
    expect(parseArgs(['sync', '--preset', 'contractor'])).toEqual({
      command: 'update',
      preset: 'contractor',
    });
  });

  it('refuses an unknown preset name instead of guessing', () => {
    expect(() => parseArgs(['update', '--preset', 'va'])).toThrow(CliError);
    expect(() => parseArgs(['update', '--preset', 'va'])).toThrow(/unknown --preset "va"/);
    expect(() => parseArgs(['update', '--preset', 'va'])).toThrow(/known: contractor/);
    expect(() => parseArgs(['update', '--preset=va'])).toThrow(/unknown --preset "va"/);
    expect(() => parseArgs(['update', '--preset'])).toThrow(/--preset requires a preset name/);
    // A flag where the name belongs is not a name.
    expect(() => parseArgs(['update', '--preset', '--title', '4'])).toThrow(
      /--preset requires a preset name/,
    );
  });

  it('fails when --preset and CFR_TITLES name different titles', () => {
    const parsed = parseArgs(['update', '--preset', 'contractor']);
    expect(() => loadConfigForCommand({ CFR_TITLES: '4,38' }, parsed)).toThrow(CliError);
    expect(() => loadConfigForCommand({ CFR_TITLES: '4,38' }, parsed)).toThrow(
      /--preset contractor chooses CFR titles 2, 32, 48/,
    );
    expect(() => loadConfigForCommand({ CFR_TITLES: '4,38' }, parsed)).toThrow(/CFR_TITLES=4,38/);
    expect(() => loadConfigForCommand({ CFR_TITLES: 'all' }, parsed)).toThrow(
      /names every active title/,
    );
    // The same titles under both names is not a disagreement.
    expect(loadConfigForCommand({ CFR_TITLES: '2,32,48' }, parsed)).toEqual(
      loadConfig({ CFR_TITLES: '2,32,48' }),
    );
    // A blank CFR_TITLES names nothing (the compose ${X:-} case), so it
    // never disagrees — the preset simply applies.
    expect(loadConfigForCommand({ CFR_TITLES: '' }, parsed)).toEqual(
      loadConfig({ CFR_TITLES: '2,32,48' }),
    );
  });

  it('exits 2 with the preset errors, before any fetch', async () => {
    vi.stubGlobal('fetch', noNetwork());
    await withTempIndex(async (indexPath) => {
      try {
        const unknown = makeIo({ CFR_INDEX_PATH: indexPath });
        expect(await main(['update', '--preset', 'bogus'], unknown.io)).toBe(EXIT.USAGE);
        expect(unknown.err.join('')).toContain('unknown --preset "bogus"');

        const conflict = makeIo({ CFR_INDEX_PATH: indexPath, CFR_TITLES: '4,38' });
        expect(await main(['update', '--preset', 'contractor'], conflict.io)).toBe(EXIT.USAGE);
        expect(conflict.err.join('')).toContain('--preset contractor');
        expect(conflict.err.join('')).toContain('CFR_TITLES=4,38');
        expect(conflict.err.join('')).not.toContain('synced');
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it('leaves a plain update on the path it already had', () => {
    expect(parseArgs(['update'])).toEqual({ command: 'update' });
    expect(parseArgs(['update', '--title', 'all'])).toEqual({ command: 'update', title: 'all' });
    expect(parseArgs(['update', '--title=32'])).toEqual({ command: 'update', title: 32 });
    expect(loadConfigForCommand({}, { command: 'update' })).toEqual(loadConfig({}));
    expect(loadConfigForCommand({ CFR_TITLES: '4,38' }, { command: 'update' })).toEqual(
      loadConfig({ CFR_TITLES: '4,38' }),
    );
    // The usage errors `update` has always given keep their shape.
    expect(() => parseArgs(['update', 'extra'])).toThrow(/unexpected arguments/);
    expect(() => parseArgs(['update', '--title'])).toThrow(/unexpected arguments/);
    expect(() => parseArgs(['update', '--title', '4', '--title', '5'])).toThrow(
      /unexpected arguments/,
    );
    expect(() => parseArgs(['update', '--frobnicate'])).toThrow(/unexpected arguments/);
    expect(() => parseArgs(['update', '--title=0'])).toThrow(/title/);
  });

  it('syncs the same titles as CFR_TITLES=2,32,48 and remembers them', async () => {
    vi.stubGlobal('fetch', makeStubEcfr());
    try {
      await withTempIndex(async (presetIndex) => {
        const presetRun = makeIo({ CFR_INDEX_PATH: presetIndex, CFR_LOG_LEVEL: 'error' });
        expect(await main(['update', '--preset', 'contractor'], presetRun.io)).toBe(0);

        await withTempIndex(async (envIndex) => {
          const envRun = makeIo({
            CFR_INDEX_PATH: envIndex,
            CFR_TITLES: '2,32,48',
            CFR_LOG_LEVEL: 'error',
          });
          expect(await main(['update'], envRun.io)).toBe(0);

          // Same titles, same order, same receipts: only the durations differ.
          expect(syncedTitles(presetRun.out.join(''))).toEqual(['2', '32', '48']);
          expect(withoutDurations(presetRun.out.join(''))).toBe(
            withoutDurations(envRun.out.join('')),
          );

          // The index remembers the choice the way CFR_TITLES does.
          const store = Store.open(presetIndex);
          try {
            expect(store.getMeta('titles_chosen')).toBe('1');
            expect(store.chosenTitles()).toEqual([2, 32, 48]);
            expect(store.chosenTitles()).toEqual(store.indexedTitles());
            // A later command without CFR_TITLES resolves to the same titles.
            const later = loadConfigForCommand(
              { CFR_INDEX_PATH: presetIndex },
              {
                command: 'update',
              },
            );
            expect(withChosenTitles(store, later).titles).toEqual([2, 32, 48]);
          } finally {
            store.close();
          }

          // …and a later plain `update` rebuilds exactly those titles, not
          // the catalog the stub also offers (4 and 38 would show up here).
          const laterRun = makeIo({ CFR_INDEX_PATH: presetIndex, CFR_LOG_LEVEL: 'error' });
          expect(await main(['update'], laterRun.io)).toBe(0);
          expect(syncedTitles(laterRun.out.join(''))).toEqual(['2', '32', '48']);
        });
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the option and the assistant wording are documented', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const spec = readFileSync(new URL('../docs/SPEC.md', import.meta.url), 'utf8');
  /** README prose wraps; compare it as one line. */
  const flatReadme = readme.replace(/\s+/g, ' ');

  it('names the option in the CLI help, the README and the SPEC', () => {
    expect(USAGE).toContain('--preset contractor');
    expect(USAGE).toContain('Titles 2, 32 and');
    expect(commandUsage('update')).toContain('--preset contractor');
    expect(flatReadme).toContain('cfr-free update --preset contractor');
    expect(flatReadme).toContain('Titles 2, 32 and 48');
    expect(spec).toContain('cfr-free update --preset contractor');
  });

  it('tells the assistant to quote, cite, date, and never claim compliance', () => {
    // The README's contractor example carries the four parts of an answer.
    expect(flatReadme).toContain(
      'quote the regulation text, cite the section, give the index date, and never state ' +
        'that a company is compliant',
    );
    // The conflict and the unknown name are documented, not silent.
    expect(flatReadme).toContain('fails with a message naming both');
    expect(flatReadme).toContain('an unknown preset name fails');
  });

  it('says what ends the remembered choice of titles', () => {
    // The index keeps the titles it holds only until every title is asked
    // for: a full-catalog sync ends the choice for good, and later commands
    // cover every title again. The docs must not promise more than that.
    const flatUsage = USAGE.replace(/\s+/g, ' ');
    expect(flatUsage).toContain(
      'kept for later commands until a full-catalog sync ends that choice',
    );
    expect(flatReadme).toContain('until every title has been asked for');
    expect(flatReadme).toContain('update --title all');
    expect(spec).toContain('a full-catalog sync ends that choice for good');
  });
});
