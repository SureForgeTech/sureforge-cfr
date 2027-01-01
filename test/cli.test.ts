import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  CliError,
  COMMAND_NAMES,
  commandUsage,
  exitCodeFor,
  failureMessage,
  main,
  parseArgs,
  detectTerminal,
  SYNC_REMOVED_IN,
  USAGE,
} from '../src/cli.js';
import { HttpError } from '../src/core/http-client.js';
import { formatSnapshotComparison } from '../src/commands/compare.js';
import { formatIssueDiff } from '../src/commands/diff.js';
import { POINT_IN_TIME_NOTICE } from '../src/core/point-in-time.js';
import { formatSearchResults } from '../src/commands/search.js';
import { Store } from '../src/core/store.js';
import { ServiceError } from '../src/core/errors.js';
import { EXIT } from '../src/exit-codes.js';
import type { FetchLike } from '../src/core/http-client.js';
import { VERSION } from '../src/version.js';
import type { Logger } from '../src/logger.js';
import { createTestLogger, FIXTURE_STRUCTURE, makeSection, openTempStore } from './helpers.js';

/**
 * A free loopback port: the OS picks one, the reservation is released, and
 * the caller binds it after that.
 *
 * The release is a window: another process can take the port between the
 * probe closing and the server binding it.
 */
async function freeLoopbackPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/**
 * How long the CLI test waits for the server to print its URL.
 *
 * The wait used to be a fixed second of 10 ms polls. The CI run of
 * 2026-12-02 failed at that wait — "expected '' to contain 'Serving on
 * http://127.0.0.1:45201'" — and the message said nothing about what had
 * happened, so nothing could be read from it. Two things produce that
 * empty output: a start slower than the fixed budget, and a bind that
 * lost the race for the port (the port is probed, released, and bound
 * later, while other test files of the same job bind ports of their own).
 * The deadline is generous, so a slow start is no longer a failure, and a
 * timeout says what WAS printed and how long it waited.
 */
const SERVING_DEADLINE_MS = 20_000;

/**
 * Wait for the server's plain-language line, or for the server to exit.
 *
 * A server that exits before it prints has not started: the bind lost the
 * race for the port, which the caller answers with another port.
 *
 * The line has to be TERMINATED: the CLI writes the whole line in one go,
 * and a half-written line is not a line — a segment that only looks like
 * one would be read as the server's answer.
 */
async function waitForServingLine(
  out: readonly string[],
  exited: () => number | undefined,
  deadlineMs: number,
): Promise<{ line: string } | { code: number }> {
  const started = Date.now();
  for (;;) {
    const printed = out.join('');
    const line = printed.match(/^Serving on [^\n]+(?=\n)/m)?.[0];
    if (line !== undefined) return { line };
    const code = exited();
    if (code !== undefined) return { code };
    if (Date.now() - started >= deadlineMs) {
      throw new Error(
        `the server printed no "Serving on" line within ${deadlineMs} ms; printed: ${JSON.stringify(printed)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * How long {@link stopServer} waits for a server that may never exit.
 *
 * Hoisted so the assertions below cannot drift from the value they check: a
 * bound raised without a matching test change is the regression this pins.
 */
const STOP_BOUND_MS = 2_000;

/**
 * Stop the server and wait for it — but not forever.
 *
 * The abort can arrive before the server registers its listener (it
 * registers after the bind), so a wait that threw must not wait for a
 * shutdown that may never come. An abort that arrives BEFORE the server
 * registers is lost outright: the server then binds and stays up. That
 * path needs a change in the serve command, not in this test, and it is
 * only reachable when the server takes longer than the deadline to bind —
 * a run that is failing anyway.
 */
async function stopServer(controller: AbortController, running: Promise<number>): Promise<void> {
  controller.abort();
  await Promise.race([
    running,
    new Promise((resolve) => setTimeout(resolve, STOP_BOUND_MS).unref()),
  ]);
}

/**
 * Start the server and wait until it says where it is serving.
 *
 * The port is probed, released and bound later, so another process can
 * take it in between: a bind that loses that race exits with "address in
 * use" (exit 4), which is not a defect of the CLI, so the start is
 * retried on a fresh port. Three losses in a row are a failure — and any
 * OTHER exit code is a failure at once, because a retry must not
 * swallow it. Exit 4 also covers a permission error, which a port the OS
 * picked cannot produce.
 */
async function startServerUntilListening(
  indexPath: string,
  pick: () => Promise<number> = freeLoopbackPort,
): Promise<{ line: string; port: number; code: number }> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const port = await pick();
    const controller = new AbortController();
    const { out, err, io } = makeIo(
      {
        CFR_INDEX_PATH: indexPath,
        CFR_PORT: String(port),
        CFR_AUTO_SYNC: '0',
      },
      createTestLogger(),
      controller.signal,
    );
    // The exit code is read through a closure: the wait has to notice a
    // server that exited before it printed.
    let exitCode: number | undefined;
    const running = main(['serve'], io).then((code) => {
      exitCode = code;
      return code;
    });
    try {
      const outcome = await waitForServingLine(out, () => exitCode, SERVING_DEADLINE_MS);
      if ('code' in outcome) {
        await running;
        if (outcome.code !== EXIT.ADDRESS_IN_USE) {
          // The CLI's own explanation is on stderr, so it is in the
          // message: "the server exited with code 3" alone says nothing
          // about why.
          throw new Error(
            `the server exited with code ${outcome.code} before it printed its URL: ${err.join('')}`,
          );
        }
        continue;
      }
      controller.abort();
      return { line: outcome.line, port, code: await running };
    } finally {
      // The server holds the port and the store open until it is stopped,
      // so a wait that threw must not leave it running.
      await stopServer(controller, running);
    }
  }
  throw new Error('the server could not bind a free port in three attempts');
}

function makeIo(
  env: NodeJS.ProcessEnv = {},
  logger?: Logger,
  stop?: AbortSignal,
): {
  out: string[];
  err: string[];
  io: {
    out(c: string): void;
    err(c: string): void;
    env: NodeJS.ProcessEnv;
    logger?: Logger;
    stop?: AbortSignal;
  };
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (chunk) => out.push(chunk),
      err: (chunk) => err.push(chunk),
      env,
      // `exactOptionalPropertyTypes`: the property is absent, not undefined.
      ...(logger === undefined ? {} : { logger }),
      ...(stop === undefined ? {} : { stop }),
    },
  };
}

describe("the wait for the server's URL line", () => {
  it('returns the line once it is printed', async () => {
    const out: string[] = [];
    const waiting = waitForServingLine(out, () => undefined, 1_000);
    out.push('Serving on http://127.0.0.1:1234\n');
    expect(await waiting).toEqual({ line: 'Serving on http://127.0.0.1:1234' });
  });

  it('reports the exit code when the server exits before it prints', async () => {
    expect(await waitForServingLine([], () => EXIT.ADDRESS_IN_USE, 1_000)).toEqual({
      code: EXIT.ADDRESS_IN_USE,
    });
  });

  it('says what it printed when the deadline passes', async () => {
    await expect(waitForServingLine(['something else\n'], () => undefined, 50)).rejects.toThrow(
      /no "Serving on" line within 50 ms; printed: "something else\\n"/,
    );
  });

  it('does not take a half-written line for the line', async () => {
    // The CLI writes the whole line in one go, and a segment that only
    // looks like the line is not one.
    await expect(
      waitForServingLine(['Serving on http://127.0.0.1:1234'], () => undefined, 50),
    ).rejects.toThrow(/no "Serving on" line within 50 ms/);
  });

  it('stops the server it is given', async () => {
    const controller = new AbortController();
    let settled = false;
    const running = new Promise<number>((resolve) => {
      setTimeout(() => {
        settled = true;
        resolve(0);
      }, 10);
    });
    await stopServer(controller, running);
    expect(controller.signal.aborted).toBe(true);
    expect(settled).toBe(true);
  });

  it('returns even when the server never exits', { timeout: 10_000 }, async () => {
    // The bound in stopServer is what keeps a wait that threw from waiting
    // for a shutdown that may never come. Without the bound this test hangs
    // and fails on its own timeout — the pin the bound did not have (review
    // finding on #291).
    const controller = new AbortController();
    const never = new Promise<number>(() => undefined);
    const started = Date.now();
    await stopServer(controller, never);
    const elapsed = Date.now() - started;
    expect(controller.signal.aborted).toBe(true);
    // `never` cannot settle, so only the bound can have ended the wait — the
    // lower limit proves it fired rather than the race resolving at once.
    // This is the one bound here that stays a multiple of a clock duration
    // instead of a ratio of two measurements: a timer is wall-clock, so CPU
    // load does not stretch it (measured 2000-2008 ms against a 2000 ms
    // bound at load 38, 2026-12-10), while 2.5x keeps the same 5000 ms
    // ceiling the suite had.
    expect(elapsed).toBeGreaterThanOrEqual(STOP_BOUND_MS - 500);
    expect(elapsed).toBeLessThan(STOP_BOUND_MS * 2.5);
  });
});

describe('parseArgs', () => {
  it('defaults to mcp', () => {
    expect(parseArgs([])).toEqual({ command: 'mcp' });
  });

  it.each([
    [['help'], 'help'],
    [['-h'], 'help'],
    [['--help'], 'help'],
    [['version'], 'version'],
    [['-v'], 'version'],
    [['--version'], 'version'],
    [['mcp'], 'mcp'],
    [['update'], 'update'],
    [['serve'], 'serve'],
  ])('parses %j', (argv, expected) => {
    expect(parseArgs(argv)).toEqual({ command: expected });
  });

  it('selects an individual title or the active catalog for sync', () => {
    expect(parseArgs(['update', '--title=32'])).toEqual({ command: 'update', title: 32 });
    expect(parseArgs(['update', '--title', 'all'])).toEqual({ command: 'update', title: 'all' });
    expect(() => parseArgs(['update', '--title=0'])).toThrow(/title/);
  });

  it('parses export with its target path', () => {
    expect(parseArgs(['export', './backup.sqlite'])).toEqual({
      command: 'export',
      exportPath: './backup.sqlite',
    });
  });

  it('parses export with an optional jsonl|md format', () => {
    expect(parseArgs(['export', './a', 'jsonl'])).toEqual({
      command: 'export',
      exportPath: './a',
      exportFormat: 'jsonl',
    });
    expect(parseArgs(['export', './a', 'md'])).toEqual({
      command: 'export',
      exportPath: './a',
      exportFormat: 'md',
    });
  });

  it('rejects unknown commands and options', () => {
    expect(() => parseArgs(['bogus'])).toThrow(CliError);
    expect(() => parseArgs(['--frobnicate'])).toThrow(CliError);
    expect(() => parseArgs(['update', 'extra'])).toThrow(/unexpected arguments/);
  });

  it('rejects an unknown command even when it asks for help', () => {
    // The `--help` flag is answered BEFORE the command's own parser, so
    // the command has to be a KNOWN one: `cfr-free bogus --help` must say
    // the command is unknown, not print a usage block with no entry in
    // it and exit 0. The set of known commands is load-bearing here, and
    // nothing else pinned it — dropping the membership test left every
    // other CLI test green.
    expect(() => parseArgs(['bogus', '--help'])).toThrow(/unknown command/);
    expect(() => parseArgs(['bogus', '-h'])).toThrow(/unknown command/);
    // A KNOWN command still gets its own usage — the membership test
    // rejects the unknown one, it does not reject the flag.
    expect(parseArgs(['search', '--help'])).toEqual({ command: 'help', topic: 'search' });
  });

  it('explains every command the usage text advertises', () => {
    // The set of commands that have their own usage text is load-bearing:
    // it is what turns `cfr-free export --help` into an explanation
    // instead of "unknown option". Its CONTENTS were not pinned — dropping
    // one command from it left every other CLI test green, and that
    // command stopped explaining itself.
    //
    // The usage text is the list of commands the tool advertises, so the
    // two are checked against each other: every command the usage block
    // names must be one the CLI will explain. `help` and `version` are
    // the global commands and answer for themselves.
    const global = new Map([
      ['help', { command: 'help' }],
      ['version', { command: 'version' }],
    ]);
    const advertised = [...USAGE.matchAll(/^ {2}cfr-free \[?(\w[\w-]*)\]?/gm)].map(
      (match) => match[1] ?? '',
    );
    expect(advertised.length, 'the usage text must name some commands').toBeGreaterThan(0);
    for (const command of advertised) {
      expect(
        parseArgs([command, '--help']),
        `cfr-free ${command} --help must explain itself`,
      ).toEqual(global.get(command) ?? { command: 'help', topic: command });
    }
  });

  it('advertises and explains every command the parser accepts', () => {
    // The test above checks USAGE -> parser. This one checks the reverse: a
    // command with a parser but no USAGE entry is invisible in `--help` and
    // its `cfr-free <cmd> --help` cannot print a synopsis. `cite-check` was
    // exactly that omission.
    const vibeAliases = new Set(['vibe-rules', 'vibe-prompt', 'vibe-ui']);
    for (const command of COMMAND_NAMES) {
      const canonical = vibeAliases.has(command) ? 'vibe' : command;
      const synopsis =
        canonical === 'mcp'
          ? 'cfr-free [mcp]'
          : canonical === 'mcp-install'
            ? 'cfr-free mcp install'
            : `cfr-free ${canonical}`;
      expect(USAGE, `USAGE must advertise ${command}`).toContain(synopsis);
      expect(parseArgs([command, '--help']), `cfr-free ${command} --help`).toEqual({
        command: 'help',
        topic: command,
      });
      expect(commandUsage(command), `cfr-free ${command} help synopsis`).toContain(synopsis);
    }
  });

  it('shows the mcp install entry for cfr-free mcp install --help', () => {
    expect(parseArgs(['mcp', 'install', '--help'])).toEqual({
      command: 'help',
      topic: 'mcp-install',
    });
    expect(commandUsage('mcp-install')).toContain('cfr-free mcp install');
  });

  it('answers cite-check help and lists its offline usage', async () => {
    const { out, io, err } = makeIo();
    const code = await main(['cite-check', '--help'], io);
    expect(code).toBe(0);
    expect(out.join('')).toContain('cfr-free cite-check (<path> | --text');
    expect(err.join('')).toBe('');
  });

  it('rejects export without exactly one target', () => {
    expect(() => parseArgs(['export'])).toThrow(/exactly one target path/);
    expect(() => parseArgs(['export', '-o'])).toThrow(/exactly one target path/);
    expect(() => parseArgs(['export', '-o', 'jsonl'])).toThrow(/exactly one target path/);
  });

  it('rejects export with an invalid format, a flag, or extra args', () => {
    expect(() => parseArgs(['export', './a', 'xml'])).toThrow(CliError);
    expect(() => parseArgs(['export', './a', 'xml'])).toThrow(/export format must be/);
    // Dash-prefixed 2nd arg is an invalid format, not a flag.
    expect(() => parseArgs(['export', './a', '--flag'])).toThrow(CliError);
    expect(() => parseArgs(['export', './a', 'b', 'c'])).toThrow(/exactly one target path/);
    // Two positionals: target + a non-format 2nd arg (was the old arity error).
    expect(() => parseArgs(['export', 'a', 'b'])).toThrow(/export format must be/);
  });

  it('parses diff with one or two dates', () => {
    expect(parseArgs(['diff', '2026-01-01'])).toEqual({
      command: 'diff',
      fromDate: '2026-01-01',
    });
    expect(parseArgs(['diff', '2026-01-01', '2026-06-01'])).toEqual({
      command: 'diff',
      fromDate: '2026-01-01',
      toDate: '2026-06-01',
    });
  });

  it('rejects diff without dates, with extra dates, or with options', () => {
    expect(() => parseArgs(['diff'])).toThrow(/from-date and an optional to-date/);
    expect(() => parseArgs(['diff', '2026-01-01', '2026-06-01', '2026-12-01'])).toThrow(CliError);
    expect(() => parseArgs(['diff', '--flag'])).toThrow(CliError);
    expect(() => parseArgs(['diff', '2026-01-01', '-v'])).toThrow(CliError);
  });

  it('parses compare with two snapshot paths and an optional part', () => {
    expect(parseArgs(['compare', 'old.sqlite', 'new.sqlite'])).toEqual({
      command: 'compare',
      fromPath: 'old.sqlite',
      toPath: 'new.sqlite',
    });
    expect(parseArgs(['compare', 'old.sqlite', 'new.sqlite', '--part', '4'])).toEqual({
      command: 'compare',
      fromPath: 'old.sqlite',
      toPath: 'new.sqlite',
      part: '4',
    });
    expect(parseArgs(['compare', 'old.sqlite', 'new.sqlite', '--part=17'])).toEqual({
      command: 'compare',
      fromPath: 'old.sqlite',
      toPath: 'new.sqlite',
      part: '17',
    });
    // A part spelled with leading zeros names the same part: the CLI reads
    // it in the canonical spelling, as the search's parser does.
    expect(parseArgs(['compare', 'old.sqlite', 'new.sqlite', '--part', '04'])).toEqual({
      command: 'compare',
      fromPath: 'old.sqlite',
      toPath: 'new.sqlite',
      part: '4',
    });
  });

  it('rejects compare without two snapshots, with extra args, or with unknown options', () => {
    expect(() => parseArgs(['compare'])).toThrow(/from-snapshot and a to-snapshot/);
    expect(() => parseArgs(['compare', 'old.sqlite'])).toThrow(/from-snapshot and a to-snapshot/);
    expect(() => parseArgs(['compare', 'a', 'b', 'c'])).toThrow(/from-snapshot and a to-snapshot/);
    expect(() => parseArgs(['compare', 'a', 'b', '--json'])).toThrow(/unknown option for compare/);
    expect(() => parseArgs(['compare', 'a', 'b', '--part'])).toThrow(/--part requires/);
    expect(() => parseArgs(['compare', 'a', 'b', '--part', '4x'])).toThrow(
      /--part must be a CFR part number/,
    );
    expect(() => parseArgs(['compare', 'a', 'b', '--part='])).toThrow(
      /--part must be a CFR part number/,
    );
  });
});

describe('main', () => {
  it('prints usage for --help', async () => {
    const { out, io, err } = makeIo();
    const code = await main(['--help'], io);
    expect(code).toBe(0);
    expect(out.join('')).toContain('Usage:');
    expect(out.join('')).toContain('cfr-free diff <from> [to]');
    expect(out.join('')).toContain('cfr-free compare <from_snapshot> <to_snapshot>');
    expect(out.join('')).toContain('cfr-free export <path> [jsonl|md]');
    expect(err.join('')).toBe('');
  });

  it('says in plain language where the server is serving', { timeout: 30_000 }, async () => {
    // The structured log carries the URL, but a log line is not what the
    // person who started the server reads to find out where it is.
    const temp = openTempStore();
    try {
      const started = await startServerUntilListening(temp.indexPath);
      expect(started.line).toContain(`Serving on http://127.0.0.1:${started.port}`);
      expect(started.code).toBe(0);
    } finally {
      temp.cleanup();
    }
  });

  it(
    'starts again on another port when the bind loses the race for the port',
    { timeout: 30_000 },
    async () => {
      // The port is probed, released, and bound later, so another process can
      // take it in between. The bind then fails with "address in use", which
      // is not a defect of the CLI: the start is retried on a fresh port.
      const temp = openTempStore();
      const blocker = net.createServer();
      await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
      const address = blocker.address();
      const taken = typeof address === 'object' && address !== null ? address.port : 0;
      let first = true;
      const picker = async (): Promise<number> => {
        if (first) {
          first = false;
          return taken;
        }
        return freeLoopbackPort();
      };
      try {
        const started = await startServerUntilListening(temp.indexPath, picker);
        expect(started.port).not.toBe(taken);
        expect(started.line).toContain(`Serving on http://127.0.0.1:${started.port}`);
        expect(started.code).toBe(0);
      } finally {
        await new Promise<void>((resolve) => blocker.close(() => resolve()));
        temp.cleanup();
      }
    },
  );

  it('fails loudly when the server exits for another reason', { timeout: 30_000 }, async () => {
    // Only a bind that lost the race for the port is retried. An empty
    // index with auto-sync off is the CLI's own "run `cfr-free update`
    // first" failure (exit 3), and a retry must not swallow it: the
    // failure names the code and carries the CLI's own explanation — the
    // words of that explanation are the CLI's, so the assertion pins the
    // code and the fact that the explanation is there, not the wording.
    const temp = openTempStore({ seed: false });
    try {
      await expect(startServerUntilListening(temp.indexPath)).rejects.toThrow(
        /the server exited with code 3 before it printed its URL: \S/,
      );
    } finally {
      temp.cleanup();
    }
  });

  it("answers --help after a command with that command's usage", async () => {
    // `cfr-free search --help` used to fail with "unknown option for
    // search: --help" — the one thing a user asks for when they have got a
    // command wrong was the one thing the tool refused to say.
    const { out, io, err } = makeIo();
    const code = await main(['search', '--help'], io);
    expect(code).toBe(0);
    const printed = out.join('');
    expect(printed).toContain('cfr-free search <query>');
    // The per-command usage is the command's OWN entry, not the whole
    // block: the other commands' entries are not repeated here.
    expect(printed).not.toContain('cfr-free export <path>');
    // The sections every command shares are still there.
    expect(printed).toContain('CFR_INDEX_PATH');
    expect(printed).toContain('Exit codes:');
    expect(err.join('')).toBe('');
  });

  it('answers -h after a command as well', async () => {
    const { out, io } = makeIo();
    const code = await main(['update', '-h'], io);
    expect(code).toBe(0);
    expect(out.join('')).toContain('cfr-free update');
    expect(out.join('')).not.toContain('cfr-free export <path>');
  });

  it('answers --help for a command that takes no arguments', async () => {
    const { out, io } = makeIo();
    const code = await main(['serve', '--help'], io);
    expect(code).toBe(0);
    expect(out.join('')).toContain('cfr-free serve');
  });

  it("derives every command's usage from the one usage block", () => {
    // The per-command help is derived from the global block, so the two
    // cannot disagree: each command's entry is the very text the global
    // usage carries.
    const global = commandUsage('diff');
    expect(global).toContain('cfr-free diff <from> [to] [--title N]');
    // The entry's continuation line belongs to the entry.
    expect(global).toContain("(to defaults to the selected title's indexed issue date)");
    expect(commandUsage('compare')).toContain('cfr-free compare <from_snapshot> <to_snapshot>');
  });

  it('compares two stored snapshots offline through the CLI', async () => {
    const fromTemp = openTempStore({
      sections: [
        makeSection({
          citation: '4.1',
          heading: 'Evaluation criteria.',
          text: 'Shared line.\nOld criteria.',
        }),
        makeSection({ citation: '4.2', heading: 'Removed section.', text: 'Removed body.' }),
      ],
      issueDate: '2026-01-01',
    });
    const toTemp = openTempStore({
      sections: [
        makeSection({
          citation: '4.1',
          heading: 'Evaluation criteria.',
          text: 'Shared line.\nNew criteria.',
        }),
        makeSection({ citation: '4.4', heading: 'Added section.', text: 'Added body.' }),
      ],
      issueDate: '2026-02-01',
    });
    const fromPath = path.join(fromTemp.dir, 'from.sqlite');
    const toPath = path.join(toTemp.dir, 'to.sqlite');
    fromTemp.store.backupTo(fromPath);
    toTemp.store.backupTo(toPath);
    const liveIndexPath = path.join(fromTemp.dir, 'live-index.sqlite');
    const { out, err, io } = makeIo(
      { CFR_INDEX_PATH: liveIndexPath, CFR_AUTO_SYNC: '0' },
      createTestLogger(),
    );
    try {
      const code = await main(['compare', fromPath, toPath], io);
      expect(code).toBe(0);
      expect(existsSync(liveIndexPath)).toBe(false);
      const printed = out.join('');
      expect(printed).toContain('1 changed, 1 added, 1 removed between 2026-01-01 and 2026-02-01');
      expect(printed).toContain('- 4.1 — Evaluation criteria.');
      expect(printed).toContain('- 4.4 — Added section.');
      expect(printed).toContain('- 4.2 — Removed section.');
      expect(printed).toContain(`https://www.ecfr.gov/on/2026-01-01/title-38/section-4.1`);
      expect(printed).toContain(`https://www.ecfr.gov/on/2026-02-01/title-38/section-4.1`);
      expect(printed).toContain('- from line 2: Old criteria.');
      expect(printed).toContain('+ to line 2: New criteria.');
      expect(err.join('')).toBe('');
    } finally {
      fromTemp.cleanup();
      toTemp.cleanup();
    }
  });

  it('reads a CLI --part filter spelled with leading zeros as the same part', async () => {
    const fromTemp = openTempStore({
      sections: [
        makeSection({ citation: '4.1', text: 'Old part 4.' }),
        makeSection({
          citation: '17.1',
          part: '17',
          subpart: null,
          path: '/title:38/chapter:I/part:17',
          text: 'Old part 17.',
        }),
      ],
      issueDate: '2026-01-01',
    });
    const toTemp = openTempStore({
      sections: [
        makeSection({ citation: '4.1', text: 'New part 4.' }),
        makeSection({
          citation: '17.1',
          part: '17',
          subpart: null,
          path: '/title:38/chapter:I/part:17',
          text: 'New part 17.',
        }),
      ],
      issueDate: '2026-02-01',
    });
    const fromPath = path.join(fromTemp.dir, 'from.sqlite');
    const toPath = path.join(toTemp.dir, 'to.sqlite');
    fromTemp.store.backupTo(fromPath);
    toTemp.store.backupTo(toPath);
    const { out, io } = makeIo({}, createTestLogger());
    try {
      // "04" is part 4: unnormalized it would match no row, and the
      // comparison would answer "nothing changed".
      const code = await main(['compare', fromPath, toPath, '--part', '04'], io);
      expect(code).toBe(0);
      const printed = out.join('');
      expect(printed).toContain('part: 4');
      expect(printed).toContain('- 4.1 —');
      expect(printed).not.toContain('- 17.1 —');
    } finally {
      fromTemp.cleanup();
      toTemp.cleanup();
    }
  });

  it('names the titles an export covered when it covered more than one', async () => {
    const temp = openTempStore({
      sections: [
        makeSection({ citation: '4.1', text: 'Title 38 body.' }),
        makeSection({ title: 12, citation: '1026.1', text: 'Title 12 body.' }),
      ],
      issueDate: '2026-01-01',
    });
    try {
      for (const format of ['md', 'jsonl', undefined] as const) {
        const target = path.join(temp.dir, `dump-${format ?? 'sqlite'}`);
        const { out, io } = makeIo({ CFR_INDEX_PATH: temp.indexPath });
        const code = await main(
          format === undefined ? ['export', target] : ['export', target, format],
          io,
        );
        expect(code, format).toBe(EXIT.OK);
        const printed = out.join('');
        // The export writes EVERY stored title's rows, so the line says which
        // titles it covered — in every format.
        expect(printed, format).toContain(
          `exported 2 provisions from Titles 12 and 38 as ${format ?? 'sqlite'}`,
        );
      }
    } finally {
      temp.cleanup();
    }
  });

  it('keeps a single-title export line exactly as it was', async () => {
    const temp = openTempStore({ issueDate: '2026-01-01' });
    try {
      for (const format of ['md', 'jsonl', undefined] as const) {
        const target = path.join(temp.dir, `single-${format ?? 'sqlite'}`);
        const { out, io } = makeIo({ CFR_INDEX_PATH: temp.indexPath });
        const code = await main(
          format === undefined ? ['export', target] : ['export', target, format],
          io,
        );
        expect(code, format).toBe(EXIT.OK);
        // A pipeline may parse this line: a single-title export keeps it.
        expect(out.join(''), format).toMatch(
          new RegExp(`^exported \\d+ provisions as ${format ?? 'sqlite'} \\(\\d+ bytes\\) to `),
        );
      }
    } finally {
      temp.cleanup();
    }
  });

  it('applies the CLI compare --part filter', async () => {
    const fromTemp = openTempStore({
      sections: [
        makeSection({ citation: '4.1', text: 'Old part 4.' }),
        makeSection({
          citation: '17.1',
          part: '17',
          subpart: null,
          path: '/title:38/chapter:I/part:17',
          text: 'Old part 17.',
        }),
      ],
      issueDate: '2026-01-01',
    });
    const toTemp = openTempStore({
      sections: [
        makeSection({ citation: '4.1', text: 'New part 4.' }),
        makeSection({
          citation: '17.1',
          part: '17',
          subpart: null,
          path: '/title:38/chapter:I/part:17',
          text: 'New part 17.',
        }),
      ],
      issueDate: '2026-02-01',
    });
    const fromPath = path.join(fromTemp.dir, 'from.sqlite');
    const toPath = path.join(toTemp.dir, 'to.sqlite');
    fromTemp.store.backupTo(fromPath);
    toTemp.store.backupTo(toPath);
    const { out, io } = makeIo({}, createTestLogger());
    try {
      const code = await main(['compare', fromPath, toPath, '--part', '17'], io);
      expect(code).toBe(0);
      const printed = out.join('');
      expect(printed).toContain('part: 17');
      expect(printed).toContain('- 17.1 —');
      expect(printed).not.toContain('- 4.1 —');
    } finally {
      fromTemp.cleanup();
      toTemp.cleanup();
    }
  });

  it('maps a missing snapshot to exit code 2 with actionable guidance', async () => {
    const { err, io } = makeIo({ CFR_LOG_LEVEL: 'error' }, createTestLogger());
    const code = await main(['compare', 'missing.sqlite', 'also-missing.sqlite'], io);
    expect(code).toBe(2);
    expect(err.join('')).toContain('the from snapshot does not exist');
    expect(err.join('')).toContain('cfr-free export');
  });

  it('maps same-file and non-index snapshot inputs to exit code 2', async () => {
    const temp = openTempStore({ issueDate: '2026-01-01' });
    const snapshotPath = path.join(temp.dir, 'snapshot.sqlite');
    const foreignPath = path.join(temp.dir, 'foreign.sqlite');
    temp.store.backupTo(snapshotPath);
    writeFileSync(foreignPath, 'not a database');
    const { err, io } = makeIo({ CFR_LOG_LEVEL: 'error' }, createTestLogger());
    try {
      const same = await main(['compare', snapshotPath, snapshotPath], io);
      expect(same).toBe(2);
      expect(err.join('')).toContain('same file');

      const foreign = await main(['compare', foreignPath, snapshotPath], io);
      expect(foreign).toBe(2);
      expect(err.join('')).toContain('the from snapshot could not be opened');
      // The server's own path stays out of the message.
      expect(err.join('')).not.toContain(foreignPath);
    } finally {
      temp.cleanup();
    }
  });

  it('formats a snapshot comparison for terminal readers', () => {
    const comparison = {
      title: 38,
      from: { path: '/snapshots/old.sqlite', issueDate: '2026-01-01' },
      to: { path: '/snapshots/new.sqlite', issueDate: '2026-02-01' },
      part: null,
      added: [],
      removed: [],
      changed: [
        {
          citation: '4.1',
          kind: 'section' as const,
          heading: 'Evaluation criteria.',
          headingChanged: true,
          previousHeading: 'Old criteria.',
          chapter: 'I',
          part: '4',
          subpart: 'B',
          path: '/title:38/chapter:I/part:4/subpart:B',
          fromIssueDate: '2026-01-01',
          toIssueDate: '2026-02-01',
          fromSourceUrl: 'https://www.ecfr.gov/on/2026-01-01/title-38/section-4.1',
          toSourceUrl: 'https://www.ecfr.gov/on/2026-02-01/title-38/section-4.1',
          imageContent: false,
          summary: {
            truncated: false,
            hunks: [
              { fromLine: 1, toLine: null, type: 'del' as const, text: 'Old criteria.' },
              { fromLine: null, toLine: 1, type: 'add' as const, text: 'New criteria.' },
            ],
          },
        },
      ],
      truncated: false,
    };
    const printed = formatSnapshotComparison(comparison);
    expect(printed).toContain('1 changed, 0 added, 0 removed');
    expect(printed).toContain('previously: Old criteria.');
    expect(printed).toContain('chapter I / part 4 / subpart B');
    expect(printed).toContain('- from line 1: Old criteria.');
    expect(printed).toContain('+ to line 1: New criteria.');
  });

  it('formats snapshot comparison edge cases for terminal readers', () => {
    const change = (overrides: Record<string, unknown>) => ({
      citation: '4.1',
      kind: 'section' as const,
      heading: 'Evaluation criteria.',
      headingChanged: false,
      previousHeading: null,
      chapter: null,
      part: null,
      subpart: null,
      path: '/title:38/chapter:I/part:4',
      fromIssueDate: '2026-01-01',
      toIssueDate: '2026-02-01',
      fromSourceUrl: null,
      toSourceUrl: 'https://www.ecfr.gov/on/2026-02-01/title-38/section-4.1',
      imageContent: false,
      summary: { truncated: false, hunks: [] },
      ...overrides,
    });
    const comparison = {
      title: 38,
      from: { path: '/snapshots/old.sqlite', issueDate: '2026-01-01' },
      to: { path: '/snapshots/new.sqlite', issueDate: '2026-02-01' },
      part: '4',
      added: [
        change({
          citation: '4.9',
          imageContent: true,
          summary: { truncated: true, hunks: [] },
        }),
      ],
      removed: [
        change({
          citation: '4.8',
          toSourceUrl: null,
          fromSourceUrl: 'https://www.ecfr.gov/on/2026-01-01/title-38/section-4.8',
          summary: {
            truncated: false,
            hunks: [
              {
                fromLine: 3,
                toLine: 3,
                type: 'same' as const,
                text: 'line one\nline two',
              },
            ],
          },
        }),
      ],
      changed: [],
      truncated: true,
    };
    const printed = formatSnapshotComparison(comparison);
    expect(printed).toContain('part: 4');
    expect(printed).toContain('0 changed, at least 1 added, at least 1 removed');
    expect(printed).toContain(
      'one or more category lists were cut (at the 100-entry cap or the 200000-character response budget)',
    );
    expect(printed).toContain('from: (absent)');
    expect(printed).toContain('image content: true');
    expect(printed).toContain('summary (truncated):');
    expect(printed).toContain('(no text lines differ)');
    expect(printed).toContain('to:   (absent)');
    expect(printed).toContain('    - from line 3 → to line 3: line one line two');
  });

  it('prints the package version', async () => {
    const { out, io } = makeIo();
    const code = await main(['version'], io);
    expect(code).toBe(0);
    expect(out.join('').trim()).toBe(VERSION);
  });

  it('returns exit code 2 for unknown commands', async () => {
    const { err, io } = makeIo();
    const code = await main(['bogus'], io);
    expect(code).toBe(2);
    expect(err.join('')).toContain('unknown command');
  });

  it('returns exit code 2 for an unknown command that asks for help', async () => {
    // The exit code and the message are the whole point: a user who
    // mistypes a command and asks for help must be told the command does
    // not exist, not handed a usage block with no entry for it and a
    // success status.
    const { out, err, io } = makeIo();
    const code = await main(['bogus', '--help'], io);
    expect(code).toBe(2);
    expect(err.join('')).toContain('unknown command');
    expect(out.join(''), 'an unknown command must not print a usage block').toBe('');
  });

  it('returns exit code 2 for configuration errors', async () => {
    const { err, io } = makeIo({ CFR_HOST: '0.0.0.0' });
    const code = await main(['serve'], io);
    expect(code).toBe(2);
    expect(err.join('')).toContain('CFR_ALLOW_REMOTE=1');
  });

  it('reports usage errors from commands with extra args', async () => {
    const { err, io } = makeIo();
    const code = await main(['update', '--force'], io);
    expect(code).toBe(2);
    expect(err.join('')).toContain('unexpected arguments');
  });

  it('returns exit code 3 when the index is unavailable', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-'));
    const { err, io } = makeIo({
      CFR_INDEX_PATH: path.join(dir, 'index.sqlite'),
      CFR_AUTO_SYNC: '0',
      CFR_LOG_LEVEL: 'error',
    });
    try {
      const code = await main(['mcp'], io);
      expect(code).toBe(3);
      expect(err.join('')).toContain('cfr-free update');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns exit code 2 for an invalid input, not 1', async () => {
    // The README's exit-code table gives code 2 to usage errors, and a
    // script that retries on 1 would otherwise retry a typo forever. A
    // malformed citation is a usage mistake: it is refused before any
    // fetch, so nothing here touches the network.
    const { err, io } = makeIo({ CFR_LOG_LEVEL: 'error' });
    const code = await main(['historical', '2026-01-01', 'not a citation', '--title', '38'], io);
    expect(code).toBe(2);
    expect(err.join('')).toContain('not a citation');
  });

  it('explains an upstream failure without the endpoint path', () => {
    // `historical`, `diff` and `redline` reach eCFR directly, so their
    // failures arrive as a raw HttpError. The user needs to know they are
    // offline, not which endpoint failed: no user action depends on the
    // path, and the raw message is developer-facing.
    const failure = new HttpError(
      'request failed for /api/versioner/v1/full/2026-01-01/title-38.xml: fetch failed',
      '/api/versioner/v1/full/2026-01-01/title-38.xml',
    );
    const message = failureMessage(failure);
    expect(message).toContain('eCFR could not be reached');
    expect(message).toContain('network connection');
    expect(message).not.toContain('/api/versioner');

    const serverSide = new HttpError('request failed for /api/versioner/v1/titles.json', '/x', 503);
    expect(failureMessage(serverSide)).toContain('eCFR answered HTTP 503');
    // eCFR answered, so the reader's network is not the suspect: advising a
    // network check would send them after the wrong thing.
    expect(failureMessage(serverSide)).not.toContain('network connection');
    expect(failureMessage(serverSide)).toContain('try again later');

    // A refusal is not a failure to reach: there is nothing the reader can
    // do but change the request, so no advice is offered at all.
    const refused = new HttpError('request failed for /api/versioner/v1/titles.json', '/x', 404);
    expect(failureMessage(refused)).toBe('eCFR answered HTTP 404');

    // An answer that was not JSON is still an answer: eCFR replied, the
    // reply was not its data. The reader's router is not the suspect, and
    // telling them to check it sends them after the wrong thing.
    const notJson = new HttpError('invalid JSON response from /x', '/x', 200, 'parse');
    expect(failureMessage(notJson)).toContain('eCFR answered, but not with valid JSON');
    expect(failureMessage(notJson)).not.toContain('network connection');

    // A body over the cap is not a success either, even though it carries
    // the status of the answer it came with.
    const tooLarge = new HttpError('response from /x exceeds 52428800 bytes', '/x', 200, 'size');
    expect(failureMessage(tooLarge)).toContain('the response was too large');
    expect(failureMessage(tooLarge)).not.toContain('HTTP 200');
    expect(failureMessage(tooLarge)).not.toContain('network connection');

    // An ordinary failure keeps its own message.
    expect(failureMessage(new Error('the index has no structure data'))).toBe(
      'the index has no structure data',
    );
  });

  it("records the upstream detail in the log, not on the reader's line", async () => {
    // The endpoint and the upstream's own words are developer-facing: they
    // stay off the reader's line, but they must not vanish either. The
    // structured log is where they belong.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-diff-'));
    vi.stubGlobal('fetch', async () => new Response('upstream said no', { status: 400 }));
    const logger = createTestLogger();
    const { err, io } = makeIo(
      { CFR_INDEX_PATH: path.join(dir, 'index.sqlite'), CFR_LOG_LEVEL: 'error' },
      logger,
    );
    try {
      const code = await main(['diff', '2026-01-01', '2026-06-01', '--title', '38'], io);
      expect(code).toBe(1);
      // The reader's line says what happened, and no endpoint.
      expect(err.join('')).toContain('eCFR answered HTTP 400');
      expect(err.join('')).not.toContain('/api/versioner');
      // The detail reaches the log.
      const errors = logger.records.filter((record) => record.level === 'error');
      expect(errors.length).toBeGreaterThan(0);
      const fields = errors[errors.length - 1]?.fields as Record<string, unknown> | undefined;
      expect(String(fields?.['url'])).toContain('/api/versioner');
      expect(String(fields?.['message'])).toContain('upstream said no');
      expect(fields?.['status']).toBe(400);
      // The kind is the machine-readable discriminator: a status alone
      // cannot tell an upstream that answered 200 with a page of HTML from
      // one that answered 200 with a body over the cap.
      expect(fields?.['kind']).toBe('status');
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports a date before the eCFR archive as a usage error, not a service failure', async () => {
    // eCFR serves no revision for a date before its point-in-time archive
    // starts. That is the reader's argument, not a service failure: the
    // exit code must be 2 (usage), not 1 — the code a script would retry
    // forever. The floor is enforced at the unit, HTTP and MCP levels;
    // this is the CLI's own exit code.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-archive-'));
    vi.stubGlobal('fetch', async () => new Response('not found', { status: 404 }));
    const { err, io } = makeIo(
      { CFR_INDEX_PATH: path.join(dir, 'index.sqlite'), CFR_LOG_LEVEL: 'error' },
      createTestLogger(),
    );
    try {
      const code = await main(['historical', '2016-06-01', '38 CFR 4.130'], io);
      expect(code).toBe(2);
      expect(err.join('')).toContain('the point-in-time archive floor this tool applies');
      // No upstream status and no endpoint on the reader's line.
      expect(err.join('')).not.toContain('HTTP 404');
      expect(err.join('')).not.toContain('/api/versioner');
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not tell the reader to run `cfr-free update` when they ARE running it', async () => {
    // The reader invoked `cfr-free update`; advice to run `cfr-free update`
    // again is circular and sends them nowhere.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-sync-'));
    vi.stubGlobal('fetch', async () => new Response('upstream said no', { status: 400 }));
    const { err, io } = makeIo(
      { CFR_INDEX_PATH: path.join(dir, 'index.sqlite'), CFR_LOG_LEVEL: 'error' },
      createTestLogger(),
    );
    try {
      const code = await main(['update', '--title', '38'], io);
      expect(code).toBe(1);
      expect(err.join('')).toContain('could not build the index from eCFR');
      expect(err.join('')).toContain('eCFR answered HTTP 400');
      expect(err.join('')).not.toContain('cfr-free update');
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const SYNC_XML_V1 = `<ECFR><DIV1 N="38" TYPE="TITLE"><HEAD>Title 38</HEAD><DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD><DIV5 N="4" TYPE="PART"><HEAD>Part 4</HEAD><DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 Diagnosis of mental disorders.</HEAD><P>Body text.</P></DIV8><DIV9 N="Appendix A to Part 4" TYPE="APPENDIX"><HEAD>Appendix A to Part 4—Table</HEAD><P>Appendix text.</P></DIV9></DIV5></DIV3></ECFR>`;
const SYNC_XML_V2 = `<ECFR><DIV1 N="38" TYPE="TITLE"><HEAD>Title 38</HEAD><DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD><DIV5 N="4" TYPE="PART"><HEAD>Part 4</HEAD><DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 Diagnosis of mental disorders.</HEAD><P>Amended body text.</P></DIV8><DIV8 N="4.130" TYPE="SECTION"><HEAD>§ 4.130 Evaluation of residual functional capacity.</HEAD><P>New section text.</P></DIV8></DIV5></DIV3></ECFR>`;

function makeSyncFetch(getXml: () => string): FetchLike {
  return async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/titles.json'))
      return Response.json({
        titles: [
          {
            number: 38,
            name: 'Title 38',
            latest_issue_date: '2026-08-27',
            up_to_date_as_of: '2026-10-09',
            latest_amended_on: '2026-08-27',
          },
        ],
      });
    if (url.pathname.includes('/structure/')) return Response.json(FIXTURE_STRUCTURE);
    if (url.pathname.includes('/full/'))
      return new Response(getXml(), {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    return new Response('not found', { status: 404 });
  };
}

const TITLE_32_SYNC_XML = `<ECFR><DIV1 N="32" TYPE="TITLE"><HEAD>Title 32</HEAD><DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD><DIV5 N="70" TYPE="PART"><HEAD>Part 70</HEAD><DIV8 N="70.3" TYPE="SECTION"><HEAD>§ 70.3 Definitions.</HEAD><P>National defense terms.</P></DIV8></DIV5></DIV3></ECFR>`;

const TITLE_32_SYNC_STRUCTURE = {
  type: 'title',
  identifier: '32',
  label: 'Title 32—National Defense',
  children: [
    {
      type: 'chapter',
      identifier: 'I',
      label: 'Chapter I',
      children: [
        {
          type: 'part',
          identifier: '70',
          label: 'Part 70',
          children: [{ type: 'section', identifier: '70.3', label: '§ 70.3', children: [] }],
        },
      ],
    },
  ],
};

/** A stub eCFR serving BOTH titles: the schedule lists 38 and 32, and the
 *  document routes answer per `title-N` path segment. */
function makeMultiTitleSyncFetch(): FetchLike {
  return async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/titles.json'))
      return Response.json({
        titles: [
          {
            number: 32,
            name: 'Title 32',
            latest_issue_date: '2026-11-06',
            up_to_date_as_of: '2026-11-06',
            latest_amended_on: '2026-11-06',
          },
          {
            number: 38,
            name: 'Title 38',
            latest_issue_date: '2026-08-27',
            up_to_date_as_of: '2026-10-09',
            latest_amended_on: '2026-08-27',
          },
        ],
      });
    if (url.pathname.includes('/structure/'))
      return Response.json(
        url.pathname.includes('title-32') ? TITLE_32_SYNC_STRUCTURE : FIXTURE_STRUCTURE,
      );
    if (url.pathname.includes('/full/'))
      return new Response(url.pathname.includes('title-32') ? TITLE_32_SYNC_XML : SYNC_XML_V1, {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    return new Response('not found', { status: 404 });
  };
}

describe('exitCodeFor', () => {
  it('maps a usage mistake to 2 and a deployment fault to 1', () => {
    // A `ServiceError` carrying `invalid_input` is the READER's mistake, so
    // it exits 2 (usage). `unavailable` is a DEPLOYMENT fault — the service
    // was wired without the client it needs — and must exit 1: a script
    // that treats it as a usage error retries a misconfigured server as if
    // the reader had made a typo.
    expect(exitCodeFor(new ServiceError('bad input', 'invalid_input'))).toBe(EXIT.USAGE);
    expect(exitCodeFor(new ServiceError('no eCFR client injected', 'unavailable'))).toBe(
      EXIT.ERROR,
    );
    expect(exitCodeFor(new ServiceError('missing provision', 'not_found'))).toBe(EXIT.ERROR);
  });
});

describe('main: sync output', () => {
  it('syncs every configured title and prints one line per title', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-multititle-'));
    vi.stubGlobal('fetch', makeMultiTitleSyncFetch());
    const { out, io } = makeIo({
      CFR_INDEX_PATH: path.join(dir, 'index.sqlite'),
      CFR_TITLES: '38,32',
      CFR_LOG_LEVEL: 'error',
    });
    try {
      expect(await main(['update'], io)).toBe(0);
      const printed = out.join('');
      // Explicit lists keep the original Title 38 priority.
      expect(printed).toMatch(
        /title 38: synced 1 sections \+ 1 appendices \(issue date 2026-10-09; no provision changes; \d+ ms; corpus hash [0-9a-f]{64}\)\n/,
      );
      expect(printed).toMatch(
        /title 32: synced 1 sections \+ 0 appendices \(issue date 2026-11-06; no provision changes; \d+ ms; corpus hash [0-9a-f]{64}\)\n/,
      );
      expect(printed.indexOf('title 38:')).toBeLessThan(printed.indexOf('title 32:'));
      // Both titles' rows are in the one index file, each under its own
      // authority — the Title 38 rows did not wipe the Title 32 ones.
      const store = Store.open(path.join(dir, 'index.sqlite'));
      try {
        expect(store.getSection('70.3', 'section', 32)).not.toBeNull();
        expect(store.getSection('4.125', 'section', 38)).not.toBeNull();
        expect(store.getMeta('title.32.issue_date')).toBe('2026-11-06');
        expect(store.getMeta('title.38.issue_date')).toBe('2026-10-09');
      } finally {
        store.close();
      }
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the single-title output shape when only Title 38 is enabled', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-sync-'));
    let xml = SYNC_XML_V1;
    const fetchFn = makeSyncFetch(() => xml);
    vi.stubGlobal('fetch', fetchFn);
    const { out, io } = makeIo({
      CFR_INDEX_PATH: path.join(dir, 'index.sqlite'),
      CFR_LOG_LEVEL: 'error',
    });
    try {
      // Baseline (no previous index) and identical re-sync: 0/0/0 by design.
      expect(await main(['update'], io)).toBe(0);
      expect(out.join('')).toMatch(/; no provision changes; \d+ ms; corpus hash [0-9a-f]{64}\)\n$/);
      expect(await main(['update'], io)).toBe(0);
      expect(out.join('')).toMatch(/; no provision changes; \d+ ms; corpus hash [0-9a-f]{64}\)\n$/);
      // Amended upstream: 4.125 changed, 4.130 added, Appendix A removed.
      xml = SYNC_XML_V2;
      expect(await main(['update'], io)).toBe(0);
      expect(out.join('')).toMatch(
        /synced 2 sections \+ 0 appendices \(issue date 2026-10-09; 1 changed, 1 added, 1 removed; \d+ ms; corpus hash [0-9a-f]{64}\)\n$/,
      );
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('main: at a terminal', () => {
  /** A terminal on every stream; `screen` collects stdout and stderr together. */
  function atTerminal(env: NodeJS.ProcessEnv): {
    out: string[];
    err: string[];
    io: Parameters<typeof main>[1];
  } {
    const { out, err, io } = makeIo(env);
    const stderr = { write: (chunk: string) => void err.push(chunk) };
    return { out, err, io: { ...io, terminal: { stdin: true, stdout: true, stderr } } };
  }

  async function withIndex(run: (indexPath: string) => Promise<void>): Promise<void> {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-terminal-'));
    try {
      await run(path.join(dir, 'index.sqlite'));
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('bare cfr-free prepares the index, says what to do next, and exits', async () => {
    await withIndex(async (indexPath) => {
      vi.stubGlobal('fetch', makeMultiTitleSyncFetch());
      const { out, err, io } = atTerminal({ CFR_INDEX_PATH: indexPath, CFR_TITLES: '38,32' });
      expect(await main([], io)).toBe(0);
      // The older of the two issue dates: true of both titles.
      expect(out.join('')).toContain(
        'Ready: 3 provisions in 2 titles, current through 2026-10-09.',
      );
      expect(out.join('')).toContain('cfr-free serve');
      expect(err.join('')).toContain('Done: 2 titles ready');
      expect(err.join('')).not.toContain('{"time"');
    });
  });

  it.each([
    ['nothing', undefined],
    ['stdin only', { stdin: true, stdout: false }],
    ['stdout only', { stdin: false, stdout: true }],
    ['stderr only', { stdin: false, stdout: false, stderr: { write: () => undefined } }],
  ])('bare cfr-free stays the MCP server with a terminal on %s', async (_name, terminal) => {
    await withIndex(async (indexPath) => {
      // An empty index with auto-sync off stops the server before it takes
      // over this process's stdio; the welcome screen would print first.
      const { out, io } = makeIo({ CFR_INDEX_PATH: indexPath, CFR_AUTO_SYNC: '0' });
      const code = await main([], terminal === undefined ? io : { ...io, terminal });
      expect(code).toBe(EXIT.INDEX_UNAVAILABLE);
      expect(out).toEqual([]);
    });
  });

  it('reads each stream on its own, and a pipe is not a terminal', () => {
    const write = (): void => undefined;
    const tty = { isTTY: true, write };
    expect(detectTerminal({ stdin: {}, stdout: {}, stderr: { write } })).toEqual({
      stdin: false,
      stdout: false,
    });
    expect(detectTerminal({ stdin: tty, stdout: {}, stderr: tty })).toEqual({
      stdin: true,
      stdout: false,
      stderr: tty,
    });
  });

  it('explains an unreachable title list the same way as an unreachable title', async () => {
    await withIndex(async (indexPath) => {
      vi.stubGlobal('fetch', async () => {
        throw new TypeError('fetch failed');
      });
      const { err, io } = atTerminal({ CFR_INDEX_PATH: indexPath });
      expect(await main([], io)).toBe(1);
      expect(err.join('')).toContain('could not build the index from eCFR');
      expect(err.join('')).not.toContain('/api/versioner');
    });
  }, 30_000);

  it('reports a failed first download in plain words, once', async () => {
    await withIndex(async (indexPath) => {
      vi.stubGlobal('fetch', async () => {
        throw new TypeError('fetch failed');
      });
      const { out, err, io } = atTerminal({ CFR_INDEX_PATH: indexPath, CFR_TITLES: '38' });
      expect(await main([], io)).toBe(1);
      expect(out.join('')).not.toContain('Ready');
      expect(err.join('').match(/could not build the index/g)).toHaveLength(1);
      expect(err.join('')).not.toContain('/api/versioner');
    });
  }, 30_000);

  it('update sums up several titles instead of printing one receipt per title', async () => {
    await withIndex(async (indexPath) => {
      vi.stubGlobal('fetch', makeMultiTitleSyncFetch());
      const { out, io } = atTerminal({ CFR_INDEX_PATH: indexPath, CFR_TITLES: '38,32' });
      expect(await main(['update'], io)).toBe(0);
      expect(out.join('')).toBe(
        '2 sections and 1 appendix in 2 titles (eCFR issue date 2026-10-09, 2026-11-06)\n',
      );
    });
  });

  it('a partly failed update names the title it did rebuild, without the receipt', async () => {
    await withIndex(async (indexPath) => {
      const all = makeMultiTitleSyncFetch();
      const fetchWithout32: FetchLike = async (input, init) => {
        if (String(input).includes('title-32')) throw new TypeError('fetch failed');
        return await all(input, init);
      };
      vi.stubGlobal('fetch', fetchWithout32);
      const { out, err, io } = atTerminal({ CFR_INDEX_PATH: indexPath, CFR_TITLES: '38,32' });
      expect(await main(['update'], io)).toBe(1);
      expect(out.join('')).toContain(
        'in 1 title (eCFR issue date 2026-10-09)\nUpdated: Title 38\n',
      );
      expect(out.join('')).not.toContain('corpus hash');
      expect(err.join('')).toContain('cfr-free: Title 32: could not build the index from eCFR');
    });
  }, 30_000);

  it('says so when some titles could not be downloaded, instead of Ready', async () => {
    await withIndex(async (indexPath) => {
      const all = makeMultiTitleSyncFetch();
      const fetchWithout32: FetchLike = async (input, init) => {
        if (String(input).includes('title-32')) throw new TypeError('fetch failed');
        return await all(input, init);
      };
      vi.stubGlobal('fetch', fetchWithout32);
      const { out, err, io } = atTerminal({ CFR_INDEX_PATH: indexPath, CFR_TITLES: '38,32' });
      expect(await main([], io)).toBe(0);
      expect(out.join('')).toContain(
        'Usable, but some titles are missing or out of date: 2 provisions in 1 title',
      );
      expect(out.join('')).toContain('Run `cfr-free update` to finish.');
      expect(out.join('')).not.toContain('Ready');
      expect(err.join('')).toContain('could not update Title 32');
    });
  }, 30_000);

  it('CFR_LOG_LEVEL asks for the JSON log, at that level, even at a terminal', async () => {
    await withIndex(async (indexPath) => {
      vi.stubGlobal('fetch', makeMultiTitleSyncFetch());
      const logged: string[] = [];
      const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        logged.push(String(chunk));
        return true;
      });
      try {
        const env = { CFR_INDEX_PATH: indexPath, CFR_TITLES: '38' };
        const info = atTerminal({ ...env, CFR_LOG_LEVEL: 'info' });
        expect(await main(['update'], info.io)).toBe(0);
        const messages = logged.map((line) => (JSON.parse(line) as { message: string }).message);
        expect(messages).toContain('index rebuilt');
        expect(info.err.join('')).toBe('');

        logged.length = 0;
        const error = atTerminal({ ...env, CFR_LOG_LEVEL: 'error' });
        expect(await main(['update'], error.io)).toBe(0);
        expect(logged).toEqual([]);
        expect(error.err.join('')).toBe('');
      } finally {
        spy.mockRestore();
      }
    });
  });
});

describe('main: the old sync command', () => {
  it('still updates the index, and says when it goes away', async () => {
    expect(parseArgs(['sync', '--title', '5'])).toEqual({ command: 'update', title: 5 });
    const { err, io } = makeIo({ CFR_INDEX_PATH: '/nonexistent/x.sqlite', CFR_TITLES: '0' });
    await main(['sync'], io);
    expect(err[0]).toBe(
      `cfr-free: 'sync' is now 'update'; the old name stops working in version ${SYNC_REMOVED_IN}\n`,
    );
    const renamed = makeIo({ CFR_TITLES: '0' });
    await main(['update'], renamed.io);
    expect(renamed.err.join('')).not.toContain('old name');
  });

  it('is gone by the release that promised to remove it', () => {
    const order = (version: string): number =>
      version.split('.').reduce((sum, part) => sum * 1000 + Number.parseInt(part, 10), 0);
    if (order(VERSION) >= order(SYNC_REMOVED_IN)) expect(COMMAND_NAMES).not.toContain('sync');
    else expect(COMMAND_NAMES).toContain('sync');
  });
});

const DIFF_FROM = '2026-01-01';
const DIFF_TO = '2026-06-09'; // also the synced index's issue date in the default-to test
const DIFF_FROM_XML = `<ECFR><DIV1 N="38" TYPE="TITLE"><HEAD>Title 38</HEAD><DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD><DIV5 N="4" TYPE="PART"><HEAD>Part 4</HEAD><DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 Diagnosis of mental disorders.</HEAD><P>Body text.</P></DIV8><DIV9 N="Appendix A to Part 4" TYPE="APPENDIX"><HEAD>Appendix A to Part 4—Table</HEAD><P>Appendix text.</P></DIV9></DIV5></DIV3></ECFR>`;
const DIFF_TO_XML = `<ECFR><DIV1 N="38" TYPE="TITLE"><HEAD>Title 38</HEAD><DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD><DIV5 N="4" TYPE="PART"><HEAD>Part 4</HEAD><DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 Diagnosis of mental disorders.</HEAD><P>Amended body text.</P></DIV8><DIV8 N="4.130" TYPE="SECTION"><HEAD>§ 4.130 Evaluation of residual functional capacity.</HEAD><P>New section text.</P></DIV8><DIV9 N="Appendix A to Part 4" TYPE="APPENDIX"><HEAD>Appendix A to Part 4—Table</HEAD><P>Appendix text.</P></DIV9></DIV5></DIV3></ECFR>`;

/** Versioner stub routing full-title XML per date (diff never hits titles.json). */
function makeDiffFetch(xmlByDate: Readonly<Record<string, string>>): FetchLike {
  return async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/titles.json'))
      return Response.json({
        titles: [
          {
            number: 38,
            name: 'Title 38',
            latest_issue_date: '2026-05-20',
            up_to_date_as_of: DIFF_TO,
            latest_amended_on: '2026-05-20',
          },
        ],
      });
    if (url.pathname.includes('/structure/')) return Response.json(FIXTURE_STRUCTURE);
    const match = /\/full\/(\d{4}-\d{2}-\d{2})\/title-38\.xml$/.exec(url.pathname);
    if (match) {
      const xml = xmlByDate[match[1] as string];
      if (xml === undefined) return new Response('no such date', { status: 404 });
      return new Response(xml, { status: 200, headers: { 'content-type': 'application/xml' } });
    }
    return new Response('not found', { status: 404 });
  };
}

describe('formatIssueDiff', () => {
  it('renders the no-changes summary with no citation lists', () => {
    const text = formatIssueDiff({
      title: 38,
      fromIssueDate: DIFF_FROM,
      toIssueDate: DIFF_TO,
      changed: [],
      added: [],
      removed: [],
      notice: POINT_IN_TIME_NOTICE,
    });
    expect(text).toContain(`no provision changes between ${DIFF_FROM} and ${DIFF_TO}`);
    expect(text).toContain(POINT_IN_TIME_NOTICE);
  });

  it('caps long lists at CHANGE_LIST_CAP with an ellipsis note', () => {
    const citations = Array.from({ length: 101 }, (_, i) => `4.${String(i + 1).padStart(3, '0')}`);
    const text = formatIssueDiff({
      title: 38,
      fromIssueDate: DIFF_FROM,
      toIssueDate: DIFF_TO,
      changed: ['4.125'],
      added: [],
      removed: citations,
      notice: POINT_IN_TIME_NOTICE,
    });
    expect(text).toContain(`0 added`);
    expect(text).toContain('changed (1):\n  4.125\n');
    expect(text).toContain('removed (101):');
    // 100 shown (4.001 … 4.100), the 101st only via the ellipsis note.
    expect(text).toContain('  4.100\n');
    expect(text).toContain('… 1 more not shown\n');
    expect(text).not.toContain('  4.101');
  });
});

describe('main: diff output', () => {
  it('prints the summary and lists, exiting 0 with no index present', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-diff-'));
    vi.stubGlobal('fetch', makeDiffFetch({ [DIFF_FROM]: DIFF_FROM_XML, [DIFF_TO]: DIFF_TO_XML }));
    const { out, io, err } = makeIo({
      CFR_INDEX_PATH: path.join(dir, 'index.sqlite'), // never synced: no index on disk
      CFR_LOG_LEVEL: 'error',
    });
    try {
      const code = await main(['diff', DIFF_FROM, DIFF_TO, '--title', '38'], io);
      expect(code).toBe(0);
      expect(out.join('')).toContain(
        `1 changed, 1 added, 0 removed between ${DIFF_FROM} and ${DIFF_TO}`,
      );
      expect(out.join('')).toContain('changed (1):\n  4.125\n');
      expect(out.join('')).toContain('added (1):\n  4.130\n');
      expect(err.join('')).toBe('');
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports no provision changes for identical content and still exits 0', async () => {
    vi.stubGlobal('fetch', makeDiffFetch({ [DIFF_FROM]: DIFF_TO_XML, [DIFF_TO]: DIFF_TO_XML }));
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-diff-'));
    const { out, io } = makeIo({
      CFR_INDEX_PATH: path.join(dir, 'index.sqlite'),
      CFR_LOG_LEVEL: 'error',
    });
    try {
      expect(await main(['diff', DIFF_FROM, DIFF_TO, '--title', '38'], io)).toBe(0);
      const text = out.join('');
      expect(text).toContain(`no provision changes between ${DIFF_FROM} and ${DIFF_TO}`);
      // The change view states the limit on what the dates mean, on the
      // surface that shows the comparison.
      expect(text).toContain(POINT_IN_TIME_NOTICE);
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defaults the to-date to the issue date of the local index', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-diff-'));
    vi.stubGlobal('fetch', makeDiffFetch({ [DIFF_FROM]: DIFF_FROM_XML, [DIFF_TO]: DIFF_TO_XML }));
    const { out, io } = makeIo({
      CFR_INDEX_PATH: path.join(dir, 'index.sqlite'),
      CFR_LOG_LEVEL: 'error',
    });
    try {
      // Sync first: the index records issue date 2026-06-09 (up_to_date_as_of).
      expect(await main(['update'], io)).toBe(0);
      out.length = 0;
      // Single-date diff: `to` resolves from the index's issue_date meta.
      expect(await main(['diff', DIFF_FROM], io)).toBe(0);
      expect(out.join('')).toContain(
        `1 changed, 1 added, 0 removed between ${DIFF_FROM} and ${DIFF_TO}`,
      );
      expect(out.join('')).toContain('added (1):\n  4.130\n');
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns exit code 3 when the to-date must come from a missing index', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-diff-'));
    const { err, io } = makeIo({
      CFR_INDEX_PATH: path.join(dir, 'index.sqlite'),
      CFR_LOG_LEVEL: 'error',
    });
    try {
      const code = await main(['diff', DIFF_FROM], io);
      expect(code).toBe(3);
      expect(err.join('')).toContain('cfr-free update');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns exit code 3 when the index carries no issue date', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-diff-'));
    const indexPath = path.join(dir, 'index.sqlite');
    const store = Store.open(indexPath); // schema present, but never synced
    store.close();
    const { err, io } = makeIo({ CFR_INDEX_PATH: indexPath, CFR_LOG_LEVEL: 'error' });
    try {
      const code = await main(['diff', DIFF_FROM], io);
      expect(code).toBe(3);
      expect(err.join('')).toContain('has no issue date');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('parseArgs: historical', () => {
  it('parses historical with exactly two positionals', () => {
    expect(parseArgs(['historical', '2024-03-10', '4.130'])).toEqual({
      command: 'historical',
      atDate: '2024-03-10',
      citation: '4.130',
    });
  });

  it('rejects historical with too few, too many, or dash-prefixed arguments', () => {
    const usage = /cfr-free historical <at> <citation>/;
    expect(() => parseArgs(['historical'])).toThrow(CliError);
    expect(() => parseArgs(['historical', '2024-03-10'])).toThrow(usage);
    expect(() => parseArgs(['historical', '2024-03-10', '4.130', 'extra'])).toThrow(usage);
    expect(() => parseArgs(['historical', '--at', '4.130'])).toThrow(usage);
    expect(() => parseArgs(['historical', '2024-03-10', '--citation'])).toThrow(usage);
  });
});

describe('parseArgs: redline', () => {
  it('parses redline with exactly three positionals', () => {
    expect(parseArgs(['redline', '2026-01-01', '2026-06-01', '4.125'])).toEqual({
      command: 'redline',
      fromDate: '2026-01-01',
      toDate: '2026-06-01',
      citation: '4.125',
    });
  });

  it('rejects redline with too few, too many, or dash-prefixed arguments', () => {
    const usage = /cfr-free redline <from> <to> <citation>/;
    expect(() => parseArgs(['redline'])).toThrow(CliError);
    expect(() => parseArgs(['redline', '2026-01-01', '2026-06-01'])).toThrow(usage);
    expect(() => parseArgs(['redline', '2026-01-01', '2026-06-01', '4.125', 'extra'])).toThrow(
      usage,
    );
    expect(() => parseArgs(['redline', '--flag', '2026-06-01', '4.125'])).toThrow(CliError);
  });

  it('mentions the redline command in the help output', async () => {
    const { out, io, err } = makeIo();
    const code = await main(['--help'], io);
    expect(code).toBe(0);
    expect(out.join('')).toContain('cfr-free redline <from> <to> <citation>');
    expect(err.join('')).toBe('');
  });
});

// Tiny known seed for redline: 4.125 amends its second paragraph, 4.130 is
// byte-identical on both dates.
const REDLINE_FROM_XML = `<ECFR><DIV1 N="38" TYPE="TITLE"><HEAD>Title 38</HEAD><DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD><DIV5 N="4" TYPE="PART"><HEAD>Part 4</HEAD><DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 Diagnosis of mental disorders.</HEAD><P>Line one.</P><P>Line two.</P></DIV8><DIV8 N="4.130" TYPE="SECTION"><HEAD>§ 4.130 Evaluation of residual functional capacity.</HEAD><P>RFC text.</P></DIV8></DIV5></DIV3></ECFR>`;
const REDLINE_TO_XML = `<ECFR><DIV1 N="38" TYPE="TITLE"><HEAD>Title 38</HEAD><DIV3 N="I" TYPE="CHAPTER"><HEAD>Chapter I</HEAD><DIV5 N="4" TYPE="PART"><HEAD>Part 4</HEAD><DIV8 N="4.125" TYPE="SECTION"><HEAD>§ 4.125 Diagnosis of mental disorders.</HEAD><P>Line one.</P><P>Line two amended.</P></DIV8><DIV8 N="4.130" TYPE="SECTION"><HEAD>§ 4.130 Evaluation of residual functional capacity.</HEAD><P>RFC text.</P></DIV8></DIV5></DIV3></ECFR>`;

describe('main: redline output', () => {
  it('pins the summary, legend and per-hunk lines on a small seed, exiting 0', async () => {
    vi.stubGlobal(
      'fetch',
      makeDiffFetch({ [DIFF_FROM]: REDLINE_FROM_XML, [DIFF_TO]: REDLINE_TO_XML }),
    );
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-redline-'));
    const { out, io, err } = makeIo({
      CFR_INDEX_PATH: path.join(dir, 'index.sqlite'), // redline never opens the index
      CFR_LOG_LEVEL: 'error',
    });
    try {
      const code = await main(['redline', DIFF_FROM, DIFF_TO, '38 CFR 4.125'], io);
      expect(code).toBe(0);
      expect(out.join('')).toBe(
        [
          `Section 4.125: changed between ${DIFF_FROM} and ${DIFF_TO}`,
          `        | ${DIFF_FROM} | ${DIFF_TO} | text`,
          // prefix: '-' delete, '+' insert, ' ' unchanged — the empty same-line
          // renders as its prefix space (trailing space intentional).
          'L1 | L1 |  Line one.',
          'L2 | L2 |  ',
          'L3 | L- | -Line two.',
          'L- | L3 | +Line two amended.',
          '',
          `Note: ${POINT_IN_TIME_NOTICE}`,
          '',
        ].join('\n'),
      );
      expect(err.join('')).toBe('');
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prints only the summary line for an unchanged provision, still exit 0', async () => {
    vi.stubGlobal(
      'fetch',
      makeDiffFetch({ [DIFF_FROM]: REDLINE_FROM_XML, [DIFF_TO]: REDLINE_TO_XML }),
    );
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-redline-'));
    const { out, io, err } = makeIo({
      CFR_INDEX_PATH: path.join(dir, 'index.sqlite'),
      CFR_LOG_LEVEL: 'error',
    });
    try {
      const code = await main(['redline', DIFF_FROM, DIFF_TO, '38 CFR 4.130'], io);
      expect(code).toBe(0);
      expect(out.join('')).toBe(
        [
          `Section 4.130: unchanged between ${DIFF_FROM} and ${DIFF_TO}`,
          '',
          `Note: ${POINT_IN_TIME_NOTICE}`,
          '',
        ].join('\n'),
      );
      expect(err.join('')).toBe('');
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns exit code 1 for a citation missing from both dates', async () => {
    vi.stubGlobal(
      'fetch',
      makeDiffFetch({ [DIFF_FROM]: REDLINE_FROM_XML, [DIFF_TO]: REDLINE_TO_XML }),
    );
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-redline-'));
    const { out, io, err } = makeIo({
      CFR_INDEX_PATH: path.join(dir, 'index.sqlite'),
      CFR_LOG_LEVEL: 'error',
    });
    try {
      const code = await main(['redline', DIFF_FROM, DIFF_TO, '38 CFR 4.999'], io);
      expect(code).toBe(1);
      expect(out.join('')).toBe('');
      expect(err.join('')).toContain('4.999');
      expect(err.join('')).toContain(DIFF_FROM);
      expect(err.join('')).toContain(DIFF_TO);
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('cfr-free search', () => {
  it('parses the words after the command as one query', () => {
    expect(parseArgs(['search', 'PTSD', 'diagnosis'])).toMatchObject({
      command: 'search',
      query: 'PTSD diagnosis',
      json: false,
      page: 1,
      perPage: 10,
    });
  });

  it('parses the search flags, wherever they sit', () => {
    // The flag names mirror the HTTP query parameters, so a reader who knows
    // the API knows the CLI. A value may be attached with `=` or given as
    // the next argument, and a flag may come before or after the query.
    expect(
      parseArgs([
        'search',
        '--json',
        '--page=2',
        '--per-page',
        '5',
        '--part',
        '4',
        '--kind',
        'section',
        '--chapter',
        'IV',
        'PTSD',
      ]),
    ).toEqual({
      command: 'search',
      query: 'PTSD',
      json: true,
      page: 2,
      perPage: 5,
      part: '4',
      kind: 'section',
      chapter: 'IV',
    });
  });

  it('refuses a search with no query, and a dash-prefixed option', () => {
    expect(() => parseArgs(['search'])).toThrow(CliError);
    expect(() => parseArgs(['search', '--limit', '5'])).toThrow(/unknown option for search/);
  });

  it('says which flag took the word, when a value flag swallowed the query', () => {
    // `--page PTSD` leaves no query behind: the flag took the word. The
    // usual advice then reproduces the command that just failed and points
    // the reader at the wrong thing.
    expect(() => parseArgs(['search', '--page', 'PTSD'])).toThrow(/--page took the word/);
    expect(() => parseArgs(['search', '--kind', 'policy'])).toThrow(/--kind took the word/);
    // With no flag at all, the usual advice stands.
    expect(() => parseArgs(['search'])).toThrow(/search requires a query \(e\.g\./);
  });

  it('refuses a bad flag before the index is opened', async () => {
    // The same rule as the query length: a rejected flag is the reader's
    // mistake, and it must not cost a 2-3 MB sync. The flags are validated
    // where the query is — before anything is opened.
    expect(() => parseArgs(['search', '--page', 'abc', 'PTSD'])).toThrow(/must be a whole number/);
    // The service owns the wording of the rules it enforces, so the CLI and
    // the API cannot drift apart about what a rejected flag says.
    expect(() => parseArgs(['search', '--kind', 'policy', 'PTSD'])).toThrow(/the kind must be/);
    expect(() => parseArgs(['search', '--per-page', '50', 'PTSD'])).toThrow(
      /the number of results per page/,
    );
    expect(() => parseArgs(['search', 'PTSD', '--page'])).toThrow(/--page needs a value/);
    expect(() => parseArgs(['search', '--json=1', 'PTSD'])).toThrow(/--json takes no value/);

    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-'));
    const indexPath = path.join(dir, 'index.sqlite');
    const { err, io } = makeIo({ CFR_INDEX_PATH: indexPath, CFR_LOG_LEVEL: 'error' });
    try {
      const code = await main(['search', '--per-page', '50', 'PTSD'], io);
      expect(code).toBe(2);
      expect(err.join('')).toContain('the number of results per page');
      expect(existsSync(indexPath), 'the index must not be opened for a rejected flag').toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('emits the search response verbatim as JSON, for a script', async () => {
    // The prose is for a reader; a script should never have to parse it.
    const temp = openTempStore();
    try {
      const { out, io } = makeIo({
        CFR_INDEX_PATH: temp.indexPath,
        CFR_AUTO_SYNC: '0',
        CFR_MAX_AGE_DAYS: '365',
        CFR_LOG_LEVEL: 'error',
      });
      const code = await main(['search', '--json', 'disorders'], io);
      expect(code).toBe(0);
      const payload = JSON.parse(out.join('')) as Record<string, unknown>;
      // The SearchResponse, field for field.
      for (const field of [
        'query',
        'page',
        'perPage',
        'total',
        'matchMode',
        'hits',
        'indexIssueDate',
        'indexStale',
        'notice',
        'matchedTerms',
        'unmatchedTerms',
      ]) {
        expect(payload, `the JSON payload is missing ${field}`).toHaveProperty(field);
      }
      expect(payload['query']).toBe('disorders');
      expect(Array.isArray(payload['hits'])).toBe(true);
      // And none of the reader's prose.
      expect(out.join('')).not.toContain('candidate provision(s)');
    } finally {
      temp.cleanup();
    }
  });

  it('pages through the results instead of stopping at ten', async () => {
    // The ten results the command used to print were a dead end: there was
    // no route to the rest, so a reader who narrowed by the wrong wording
    // could not check the others.
    const temp = openTempStore();
    try {
      const env = {
        CFR_INDEX_PATH: temp.indexPath,
        CFR_AUTO_SYNC: '0',
        CFR_MAX_AGE_DAYS: '365',
        CFR_LOG_LEVEL: 'error',
      };
      const first = makeIo(env);
      const second = makeIo(env);
      expect(
        await main(['search', '--json', '--per-page', '1', '--page', '1', 'disorders'], first.io),
      ).toBe(0);
      expect(
        await main(['search', '--json', '--per-page', '1', '--page', '2', 'disorders'], second.io),
      ).toBe(0);

      const page1 = JSON.parse(first.out.join('')) as {
        page: number;
        hits: Array<{ citation: string }>;
      };
      const page2 = JSON.parse(second.out.join('')) as {
        page: number;
        hits: Array<{ citation: string }>;
      };
      expect(page1.page).toBe(1);
      expect(page2.page).toBe(2);
      expect(page1.hits.length).toBe(1);
      expect(page2.hits.length).toBe(1);
      expect(page2.hits[0]?.citation).not.toBe(page1.hits[0]?.citation);
    } finally {
      temp.cleanup();
    }
  });

  it('says which page the reader is on, and when it is past the last one', async () => {
    // The ten results the command used to print were a dead end, and a
    // reader who overshoots the last page was told the corpus did not
    // cover their question — when the corpus has candidates and the page
    // simply does not exist.
    const temp = openTempStore();
    try {
      const env = {
        CFR_INDEX_PATH: temp.indexPath,
        CFR_AUTO_SYNC: '0',
        CFR_MAX_AGE_DAYS: '365',
        CFR_LOG_LEVEL: 'error',
      };
      const first = makeIo(env);
      expect(await main(['search', '--per-page', '1', '--page', '1', 'disorders'], first.io)).toBe(
        0,
      );
      const text = first.out.join('');
      expect(text).toMatch(/page 1 of \d+/);

      const past = makeIo(env);
      expect(await main(['search', '--per-page', '1', '--page', '99', 'disorders'], past.io)).toBe(
        0,
      );
      const pastText = past.out.join('');
      expect(pastText).toContain('past the last one');
      expect(pastText).not.toContain('No provisions match');
      // The corpus HAS candidates; only the page does not exist.
      expect(pastText).toMatch(/candidate provision\(s\)/);
    } finally {
      temp.cleanup();
    }
  });

  it('refuses a query the index could never match, and accepts one at either bound', () => {
    // The service enforces the same rule, but it runs after the index is
    // built — and building it may pull a 2-3 MB sync. A rejected query
    // must not cost the user a download, so the CLI refuses it first.
    expect(() => parseArgs(['search', 'ab'])).toThrow(/at least 3 characters/);
    expect(() => parseArgs(['search', 'x'.repeat(201)])).toThrow(/at most 200 characters/);
    // The ACCEPT side is pinned too, and it is a separate property from the
    // reject side: a 3- or 200-character query is one the index WOULD
    // match. Without these two assertions the guard's bounds are unpinned —
    // turning `<` into `<=` (or `>` into `>=`) refuses a valid query and
    // leaves the suite green.
    expect(() => parseArgs(['search', 'abc'])).not.toThrow();
    expect(() => parseArgs(['search', 'x'.repeat(200)])).not.toThrow();
  });

  it('opens no index and downloads nothing for a rejected query', async () => {
    // CR-05's core property, in a block of its own so it can fail on its
    // own: a rejected query must cost the user no index download. The
    // assertions are ORDERED so the index one fires first — if a refactor
    // moved the validation after `ensureIndex`, the index file would exist
    // and this block would fail on THAT assertion instead of being masked
    // by the exit code (which the parseArgs block above already covers).
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-cli-'));
    const indexPath = path.join(dir, 'index.sqlite');
    const fetched: string[] = [];
    vi.stubGlobal('fetch', (input: unknown) => {
      fetched.push(String(input));
      throw new Error('a rejected query must not reach the network');
    });
    const { err, io } = makeIo({ CFR_INDEX_PATH: indexPath, CFR_LOG_LEVEL: 'error' });
    try {
      const code = await main(['search', 'ab'], io);
      expect(existsSync(indexPath), 'the index must not be opened for a rejected query').toBe(
        false,
      );
      expect(fetched, 'a rejected query must not cost the user a download').toEqual([]);
      expect(code).toBe(2);
      expect(err.join('')).toContain('at least 3 characters');
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prints the stale-index notice when the index is past its freshness limit', () => {
    const out = formatSearchResults({
      query: 'PTSD',
      page: 1,
      perPage: 10,
      total: 0,
      tier: 'or',
      indexIssueDate: '2026-08-22',
      indexStale: true,
      notice: 'local index is stale (issue date 2026-08-22) — verify against the current eCFR',
      matchedTerms: [],
      unmatchedTerms: [],
      hits: [],
    } as unknown as Parameters<typeof formatSearchResults>[0]);
    expect(out).toContain('warning: local index is stale');
  });

  it('prints the DATED verification URL for each hit, not the current one', () => {
    // A reader who pastes the CURRENT url into a memo has cited text they
    // cannot show they read: the /current/ form drops the revision. The
    // dated form is the one that proves which revision the indexed text
    // came from, and it is the same link the section read and the UI's copy
    // block use.
    const out = formatSearchResults({
      query: '4.130',
      page: 1,
      perPage: 10,
      total: 1,
      tier: 'or',
      indexIssueDate: '2026-10-16',
      indexStale: false,
      notice: null,
      matchedTerms: ['4.130'],
      unmatchedTerms: [],
      hits: [
        {
          citation: '4.130',
          citationDisplay: '38 C.F.R. § 4.130',
          heading: 'Schedule of ratings—Mental disorders.',
          snippet: '…',
          sourceUrl: 'https://www.ecfr.gov/current/title-38/section-4.130',
          sourceUrlAtIndexDate: 'https://www.ecfr.gov/on/2026-10-16/title-38/section-4.130',
          direct: true,
          inResults: true,
          partTitle: 'Evaluation of General Rating Principles',
        },
      ],
    } as unknown as Parameters<typeof formatSearchResults>[0]);
    expect(out).toContain('https://www.ecfr.gov/on/2026-10-16/title-38/section-4.130');
    expect(out).not.toContain('https://www.ecfr.gov/current/title-38/section-4.130');
  });

  it('says so when nothing matches, and states the issue date', () => {
    const out = formatSearchResults({
      query: 'zzz',
      page: 1,
      perPage: 10,
      total: 0,
      tier: 'or',
      indexIssueDate: '2026-10-16',
      indexStale: false,
      notice: null,
      matchedTerms: [],
      unmatchedTerms: ['zzz'],
      hits: [],
    } as unknown as Parameters<typeof formatSearchResults>[0]);
    expect(out).toContain('No provisions match "zzz".');
    expect(out).toContain('index issue date 2026-10-16');
    expect(out).toContain('terms not answered by these hits: zzz');
  });
});

describe('vibe coder pack cli commands', () => {
  it('parses mcp install arguments', () => {
    expect(parseArgs(['mcp-install', '--print', '--client', 'cursor'])).toEqual({
      command: 'mcp-install',
      client: 'cursor',
      workspace: undefined,
      print: true,
    });
    expect(parseArgs(['mcp-install', '--workspace'])).toEqual({
      command: 'mcp-install',
      client: undefined,
      workspace: true,
      print: false,
    });
    expect(() => parseArgs(['mcp-install', '--unknown'])).toThrow(CliError);
    expect(() => parseArgs(['mcp-install', '--client', 'invalid'])).toThrow(CliError);
  });

  it('runs mcp install --print through main', async () => {
    const { out, err, io } = makeIo();
    const code = await main(['mcp-install', '--print', '--client', 'cursor'], io);
    expect(code).toBe(0);
    expect(out.join('')).toContain('"cfr-free"');
    expect(err.join('')).toBe('');
  });

  it('parses vibe rules and prompt arguments', () => {
    expect(parseArgs(['vibe', 'rules', '--format', 'cursor', '--write'])).toEqual({
      command: 'vibe-rules',
      format: 'cursor',
      write: true,
    });
    expect(parseArgs(['vibe', 'prompt', 'ratings'])).toEqual({
      command: 'vibe-prompt',
      preset: 'ratings',
    });
    expect(() => parseArgs(['vibe', 'rules', '--format', 'bad'])).toThrow(CliError);
    expect(() => parseArgs(['vibe', 'prompt', 'bad'])).toThrow(CliError);
  });

  it('runs vibe rules and vibe prompt through main', async () => {
    const rulesIo = makeIo();
    const code1 = await main(['vibe', 'rules', '--format', 'claude'], rulesIo.io);
    expect(code1).toBe(0);
    expect(rulesIo.out.join('')).toContain('Model Context Protocol');

    const promptIo = makeIo();
    const code2 = await main(['vibe', 'prompt', 'adjudicator'], promptIo.io);
    expect(code2).toBe(0);
    expect(promptIo.out.join('')).toContain('VA Disability Claim Adjudication Prompt');
  });

  it('parses search --demo and demo commands', () => {
    expect(parseArgs(['search', '--demo', 'tinnitus'])).toEqual({
      command: 'search',
      query: 'tinnitus',
      json: false,
      page: 1,
      perPage: 10,
      demo: true,
    });
    expect(parseArgs(['demo'])).toEqual({
      command: 'serve',
      demo: true,
    });
    expect(() => parseArgs(['demo', 'extra'])).toThrow(CliError);
  });

  it('executes search --demo without needing an existing index file or network', async () => {
    const { out, err, io } = makeIo();
    const code = await main(['search', '--demo', 'tinnitus'], io);
    expect(code).toBe(0);
    expect(out.join('')).toContain('38 C.F.R. § 4.87');
    expect(err.join('')).toBe('');
  });

  it('parses and executes vibe ui command', async () => {
    expect(parseArgs(['vibe', 'ui', 'rating-card', '--framework', 'react'])).toEqual({
      command: 'vibe-ui',
      component: 'rating-card',
      framework: 'react',
      write: undefined,
      list: false,
    });
    const { out, err, io } = makeIo();
    const code = await main(['vibe', 'ui', 'rating-card'], io);
    expect(code).toBe(0);
    expect(out.join('')).toContain('DisabilityRatingCard');
    expect(err.join('')).toBe('');
  });

  it('parses and executes vibe combine command', async () => {
    expect(parseArgs(['vibe', 'combine', '50', '30', '10'])).toEqual({
      command: 'vibe-combine',
      ratings: [50, 30, 10],
    });
    const { out, err, io } = makeIo();
    const code = await main(['vibe', 'combine', '50', '30'], io);
    expect(code).toBe(0);
    expect(out.join('')).toContain('Combined Rating:      70%');
    expect(err.join('')).toBe('');
  });

  it('parses search --semantic and executes clinical expansion', async () => {
    expect(
      parseArgs(['search', '--demo', '--semantic', '--title', '38', 'ringing in ears']),
    ).toEqual({
      command: 'search',
      query: 'ringing in ears',
      json: false,
      page: 1,
      perPage: 10,
      demo: true,
      semantic: true,
      title: 38,
    });
    const { out, err, io } = makeIo();
    const code = await main(
      ['search', '--demo', '--semantic', '--title', '38', 'ringing in ears'],
      io,
    );
    expect(code).toBe(0);
    expect(out.join('')).toContain('38 C.F.R. § 4.87');
    expect(out.join('')).toContain('clinical semantic mapping: Tinnitus');
    expect(err.join('')).toBe('');
  });

  it('runs a --semantic search outside Title 38 without the mapping, and says so', async () => {
    // Another title AND every title at once: both are outside Title 38.
    for (const title of ['12', 'all']) {
      const { out, io } = makeIo();
      const code = await main(
        ['search', '--demo', '--semantic', '--title', title, '--json', 'ringing in ears'],
        io,
      );
      expect(code).toBe(0);
      const body = JSON.parse(out.join('')) as { query: string; notice: string };
      expect(body.query).toBe('ringing in ears');
      expect(body.notice).toContain('clinical semantic mapping covers Title 38 only');
    }
  });
});

describe('parseArgs: point-in-time --title (issue #303 wire)', () => {
  it('accepts --title in both forms on diff, redline and historical', () => {
    expect(parseArgs(['diff', '2026-01-01', '2026-06-01', '--title', '12'])).toEqual({
      command: 'diff',
      fromDate: '2026-01-01',
      toDate: '2026-06-01',
      title: 12,
    });
    expect(parseArgs(['diff', '2026-01-01', '--title=26'])).toEqual({
      command: 'diff',
      fromDate: '2026-01-01',
      title: 26,
    });
    expect(parseArgs(['redline', '2026-01-01', '2026-06-01', '52.219-9', '--title', '48'])).toEqual(
      {
        command: 'redline',
        fromDate: '2026-01-01',
        toDate: '2026-06-01',
        citation: '52.219-9',
        title: 48,
      },
    );
    expect(parseArgs(['historical', '2024-03-10', '12 CFR 1026.17', '--title=12'])).toEqual({
      command: 'historical',
      atDate: '2024-03-10',
      citation: '12 CFR 1026.17',
      title: 12,
    });
  });

  it('leaves the parsed command unchanged when no title is given', () => {
    expect(parseArgs(['diff', '2026-01-01'])).toEqual({ command: 'diff', fromDate: '2026-01-01' });
    expect(parseArgs(['historical', '2024-03-10', '4.130'])).toEqual({
      command: 'historical',
      atDate: '2024-03-10',
      citation: '4.130',
    });
  });

  it('rejects a title that is not a CFR title number', () => {
    for (const bad of ['0', '51', 'abc', '1.5', '']) {
      expect(() => parseArgs(['diff', '2026-01-01', '--title', bad])).toThrow(/--title/);
      expect(() => parseArgs(['historical', '2024-03-10', '4.130', `--title=${bad}`])).toThrow(
        /--title/,
      );
    }
    expect(() => parseArgs(['redline', '2026-01-01', '2026-06-01', '4.125', '--title'])).toThrow(
      /--title/,
    );
  });
});
