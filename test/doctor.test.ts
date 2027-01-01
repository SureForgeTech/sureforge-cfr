import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { main, parseArgs } from '../src/cli.js';
import { loadConfig } from '../src/config.js';
import { formatDoctorReport, runDoctorCommand } from '../src/commands/doctor.js';
import { Store } from '../src/core/store.js';
import { makeV2Index, openTempStore } from './helpers.js';

describe('cfr-free doctor', () => {
  it('parses doctor flags and rejects unknown arguments', () => {
    expect(parseArgs(['doctor'])).toEqual({ command: 'doctor', json: false });
    expect(parseArgs(['doctor', '--json'])).toEqual({ command: 'doctor', json: true });
    expect(() => parseArgs(['doctor', '--bad'])).toThrow(/unknown option/);
  });

  it('reports ok for a healthy index, supported Node, and configured MCP client', () => {
    const temp = openTempStore();
    try {
      const fakeHome = path.join(temp.dir, 'home');
      const fakeCwd = path.join(temp.dir, 'workspace');
      mkdirSync(path.join(fakeCwd, '.cursor'), { recursive: true });
      writeFileSync(
        path.join(fakeCwd, '.cursor', 'mcp.json'),
        JSON.stringify({ mcpServers: { 'cfr-free': { command: 'cfr-free', args: ['mcp'] } } }),
        'utf8',
      );
      chmodSync(temp.indexPath, 0o600);

      const config = loadConfig({ CFR_INDEX_PATH: temp.indexPath });
      const report = runDoctorCommand(config, {
        nodeVersion: 'v22.16.0',
        homeDir: fakeHome,
        cwd: fakeCwd,
        platform: 'darwin',
      });
      expect(report.ok).toBe(true);
      expect(report.checks.every((check) => check.status === 'ok')).toBe(true);
      const formatted = formatDoctorReport(report);
      expect(formatted).toContain('cfr-free doctor: ready');
      expect(formatted).toContain('Node.js v22.16.0');
      expect(formatted).not.toContain('vv22');
      expect(formatted).toContain(
        '[OK] mcp_clients: MCP server entry detected in: Cursor (workspace)',
      );
    } finally {
      temp.cleanup();
    }
  });

  it('warns on missing index, group/world permissions without mutating mode, malformed MCP JSON, and errors on old Node or non-regular path', () => {
    const temp = openTempStore();
    try {
      const emptyHome = path.join(temp.dir, 'empty-home');
      const fakeCwd = path.join(temp.dir, 'empty-cwd');
      mkdirSync(emptyHome, { recursive: true });
      mkdirSync(fakeCwd, { recursive: true });

      const missingConfig = loadConfig({ CFR_INDEX_PATH: path.join(temp.dir, 'nope.sqlite') });
      const missingReport = runDoctorCommand(missingConfig, {
        nodeVersion: '20.11.0',
        homeDir: emptyHome,
        cwd: fakeCwd,
        platform: 'win32',
      });
      expect(missingReport.ok).toBe(false);
      const text = formatDoctorReport(missingReport);
      expect(text).toContain('cfr-free doctor: action required');
      expect(text).toContain('[ERROR] node:');
      expect(text).toContain('[WARN] index:');
      expect(text).toContain('[WARN] mcp_clients:');
      expect(text).toContain('--client claude|cursor|windsurf|vscode');

      // Group-readable (0640) is flagged AND doctor does not mutate permissions on disk.
      chmodSync(temp.indexPath, 0o640);
      const permConfig = loadConfig({ CFR_INDEX_PATH: temp.indexPath });
      const permReport = runDoctorCommand(permConfig, {
        nodeVersion: '24.0.0',
        homeDir: emptyHome,
        cwd: fakeCwd,
        platform: 'linux',
      });
      const permCheck = permReport.checks.find((c) => c.id === 'permissions');
      expect(permCheck?.status).toBe('warn');
      expect(permCheck?.summary).toContain('0640');
      expect(statSync(temp.indexPath).mode & 0o777).toBe(0o640);

      // Malformed MCP config JSON triggers warning instead of false OK.
      mkdirSync(path.join(fakeCwd, '.vscode'), { recursive: true });
      writeFileSync(path.join(fakeCwd, '.vscode', 'mcp.json'), '{ "cfr-free": broken', 'utf8');
      const badMcpReport = runDoctorCommand(permConfig, {
        nodeVersion: '24.0.0',
        homeDir: emptyHome,
        cwd: fakeCwd,
        platform: 'linux',
      });
      const mcpCheck = badMcpReport.checks.find((c) => c.id === 'mcp_clients');
      expect(mcpCheck?.status).toBe('warn');
      expect(mcpCheck?.summary).toContain('Malformed MCP config JSON');

      // Directory as CFR_INDEX_PATH is rejected safely without hanging SQLite.
      const dirConfig = loadConfig({ CFR_INDEX_PATH: fakeCwd });
      const dirReport = runDoctorCommand(dirConfig, {
        nodeVersion: '24.0.0',
        homeDir: emptyHome,
        cwd: fakeCwd,
        platform: 'linux',
      });
      expect(dirReport.ok).toBe(false);
      expect(dirReport.checks.find((c) => c.id === 'index')?.status).toBe('error');
    } finally {
      temp.cleanup();
    }
  });

  it('returns exit code 1 for corrupted index and 0 for healthy index via CLI --json', async () => {
    const temp = openTempStore();
    try {
      let out = '';
      const okCode = await main(['doctor', '--json'], {
        env: { CFR_INDEX_PATH: temp.indexPath },
        out: (chunk) => {
          out += chunk;
        },
        err: () => {},
      });
      expect(okCode).toBe(0);
      const parsed = JSON.parse(out) as { ok: boolean; checks: Array<{ id: string }> };
      expect(parsed.ok).toBe(true);
      expect(parsed.checks.some((c) => c.id === 'index')).toBe(true);

      const corruptPath = path.join(temp.dir, 'corrupt.sqlite');
      writeFileSync(corruptPath, 'not a sqlite database', 'utf8');
      let errOut = '';
      const badCode = await main(['doctor', '--json'], {
        env: { CFR_INDEX_PATH: corruptPath },
        out: (chunk) => {
          errOut += chunk;
        },
        err: () => {},
      });
      expect(badCode).toBe(1);
      const badParsed = JSON.parse(errOut) as { ok: boolean };
      expect(badParsed.ok).toBe(false);
    } finally {
      temp.cleanup();
    }
  });

  it('detects cfr-free via command/args in servers map and warns on empty index', () => {
    const temp = openTempStore({ seed: false });
    try {
      const fakeHome = path.join(temp.dir, 'home');
      const fakeCwd = path.join(temp.dir, 'cwd');
      mkdirSync(path.join(fakeCwd, '.vscode'), { recursive: true });
      writeFileSync(
        path.join(fakeCwd, '.vscode', 'mcp.json'),
        JSON.stringify({
          servers: {
            other: { command: 'node', args: ['other.js'] },
            legal: { command: 'npx', args: ['-y', 'cfr-free', 'mcp'] },
          },
        }),
        'utf8',
      );
      mkdirSync(path.join(fakeCwd, '.cursor'), { recursive: true });
      writeFileSync(path.join(fakeCwd, '.cursor', 'mcp.json'), 'null', 'utf8');
      chmodSync(temp.indexPath, 0o600);

      const report = runDoctorCommand(loadConfig({ CFR_INDEX_PATH: temp.indexPath }), {
        nodeVersion: '22.16.0',
        homeDir: fakeHome,
        cwd: fakeCwd,
        platform: 'linux',
      });
      expect(report.ok).toBe(true);
      expect(report.checks.find((c) => c.id === 'index')?.status).toBe('warn');
      const mcp = report.checks.find((c) => c.id === 'mcp_clients');
      expect(mcp?.status).toBe('warn');
      expect(mcp?.summary).toContain('configured in: VS Code (workspace)');
    } finally {
      temp.cleanup();
    }
  });
});

describe('cfr-free doctor: the index verdict', () => {
  const env = {
    nodeVersion: '24.0.0',
    homeDir: '/nonexistent-home',
    cwd: '/nonexistent-cwd',
    platform: 'linux' as const,
  };

  it('reports an index written by an older cfr-free as older, not as corrupt', () => {
    const v2 = makeV2Index();
    try {
      const before = readFileSync(v2.file);
      const report = runDoctorCommand(loadConfig({ CFR_INDEX_PATH: v2.file }), env);
      const check = report.checks.find((c) => c.id === 'index');
      // The file is healthy: an older cfr-free wrote it, and the startup
      // paths adopt it in place.
      expect(check?.status).toBe('warn');
      expect(check?.summary).toContain('older cfr-free');
      expect(check?.summary).not.toMatch(/corrupt/i);
      expect(check?.summary).not.toMatch(/integrity\/open check/);
      // The remedy is the command that really upgrades the file in place.
      expect(check?.fix).toContain('cfr-free update');
      expect(report.ok).toBe(true);
      // And the check itself stays read-only: the file is byte for byte
      // the same as it was before it ran.
      expect(readFileSync(v2.file).equals(before)).toBe(true);
    } finally {
      v2.cleanup();
    }
  });

  it('still reports a truly damaged index as damaged', () => {
    const temp = openTempStore();
    try {
      const damaged = path.join(temp.dir, 'damaged.sqlite');
      writeFileSync(damaged, 'not a sqlite database', 'utf8');
      const report = runDoctorCommand(loadConfig({ CFR_INDEX_PATH: damaged }), env);
      const check = report.checks.find((c) => c.id === 'index');
      expect(check?.status).toBe('error');
      expect(check?.summary).toContain('integrity/open check');
      // A file that cannot be read at all IS damaged: the remedy rebuilds
      // it, because the inspection command cannot read it either.
      expect(check?.fix).toContain('cfr-free update');
      expect(report.ok).toBe(false);
    } finally {
      temp.cleanup();
    }
  });

  it('leaves no journal sidecars beside the index it checked', () => {
    const temp = openTempStore();
    try {
      // Nothing holds the index open: this is the state a user's index is
      // in between commands.
      temp.store.close();
      expect(existsSync(temp.indexPath + '-wal')).toBe(false);
      expect(existsSync(temp.indexPath + '-shm')).toBe(false);
      const report = runDoctorCommand(loadConfig({ CFR_INDEX_PATH: temp.indexPath }), env);
      expect(report.ok).toBe(true);
      // A read-only open of a WAL-mode index creates a -wal and a -shm and
      // leaves them behind; those leftovers used to make a later comparison
      // refuse a healthy index.
      expect(existsSync(temp.indexPath + '-wal')).toBe(false);
      expect(existsSync(temp.indexPath + '-shm')).toBe(false);
    } finally {
      temp.cleanup();
    }
  });

  it('does not remove a sidecar that another program created while the check ran', () => {
    const temp = openTempStore();
    const original = Store.open.bind(Store);
    let other: Store | undefined;
    try {
      temp.store.close();
      const wal = temp.indexPath + '-wal';
      const shm = temp.indexPath + '-shm';
      // Another program opens the index WHILE the check runs: its
      // read-only open creates the write-ahead log and the wal-index
      // beside the file. The check cannot tell those files from its own
      // — it looked for sidecars before they appeared — so they have to
      // survive the check. (Deleting them would pull the wal-index out
      // from under that program.)
      const open = vi.spyOn(Store, 'open').mockImplementation((filePath, options) => {
        other = original(filePath, { readOnly: 'live' });
        return original(filePath, options ?? {});
      });
      try {
        const report = runDoctorCommand(loadConfig({ CFR_INDEX_PATH: temp.indexPath }), env);
        expect(report.ok).toBe(true);
        expect(existsSync(wal)).toBe(true);
        expect(existsSync(shm)).toBe(true);
      } finally {
        open.mockRestore();
      }
    } finally {
      other?.close();
      temp.cleanup();
    }
  });

  it('keeps the sidecars of a program that is using the index, including an empty write-ahead log', () => {
    const temp = openTempStore();
    try {
      temp.store.close();
      const wal = temp.indexPath + '-wal';
      const shm = temp.indexPath + '-shm';
      // Another program holds the index open. Its write-ahead log is
      // EMPTY (the program only read) and the wal-index sits beside it:
      // the case the old guard test never exercised — the log it held was
      // always non-empty, so only the emptiness check protected it.
      const holder = Store.open(temp.indexPath, { readOnly: 'live' });
      try {
        expect(existsSync(wal)).toBe(true);
        expect(statSync(wal).size).toBe(0);
        expect(existsSync(shm)).toBe(true);
        const report = runDoctorCommand(loadConfig({ CFR_INDEX_PATH: temp.indexPath }), env);
        expect(report.ok).toBe(true);
        // The empty log and the wal-index belong to that program.
        expect(existsSync(wal)).toBe(true);
        expect(existsSync(shm)).toBe(true);
        // The log is checkpointed away while the program still holds the
        // index, and the check's own read-only open puts an empty one
        // back beside it. Even that sidecar is not this command's to
        // remove: the check removes nothing at all.
        rmSync(wal, { force: true });
        const second = runDoctorCommand(loadConfig({ CFR_INDEX_PATH: temp.indexPath }), env);
        expect(second.ok).toBe(true);
        expect(existsSync(wal)).toBe(true);
        expect(existsSync(shm)).toBe(true);
      } finally {
        holder.close();
      }
    } finally {
      temp.cleanup();
    }
  });

  it('offers the inspection command for a file that is not a cfr-free index', () => {
    const temp = openTempStore();
    try {
      // A healthy SQLite database that is NOT a cfr-free index: it is not
      // damaged, so the reader must not be told to delete it.
      const foreign = path.join(temp.dir, 'foreign.sqlite');
      const db = new DatabaseSync(foreign);
      db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)');
      db.close();
      const report = runDoctorCommand(loadConfig({ CFR_INDEX_PATH: foreign }), env);
      const check = report.checks.find((c) => c.id === 'index');
      expect(check?.status).toBe('error');
      expect(check?.summary).toContain('not a cfr-free index');
      // The inspection command comes first, and the file is not offered up
      // for deletion.
      expect(check?.fix).toContain('cfr-free verify');
      expect(check?.fix).not.toContain('Remove the damaged file');
      expect(report.ok).toBe(false);
    } finally {
      temp.cleanup();
    }
  });
});
