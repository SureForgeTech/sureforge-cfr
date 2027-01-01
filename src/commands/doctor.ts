import { existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { inspectPathShape } from '../core/path-shape.js';
import { ForeignDatabaseError, SCHEMA_VERSION, SchemaVersionError, Store } from '../core/store.js';
import { clientConfigPath } from './mcp-install.js';

export type DoctorStatus = 'ok' | 'warn' | 'error';

export interface DoctorCheck {
  readonly id: string;
  readonly status: DoctorStatus;
  readonly summary: string;
  readonly fix?: string | undefined;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly checks: ReadonlyArray<DoctorCheck>;
}

export interface DoctorEnvironment {
  readonly nodeVersion?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly cwd?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

const MAX_MCP_CONFIG_BYTES = 1024 * 1024;

function normalizeVersion(version: string): string {
  return version.replace(/^v/i, '');
}

function parseSemver(version: string): readonly [number, number, number] {
  const clean = normalizeVersion(version).split('-')[0] ?? '0.0.0';
  const [maj = '0', min = '0', pat = '0'] = clean.split('.');
  return [Number(maj) || 0, Number(min) || 0, Number(pat) || 0];
}

function checkNodeVersion(version: string): DoctorCheck {
  const normalized = normalizeVersion(version);
  const [major, minor] = parseSemver(normalized);
  const supported = major > 22 || (major === 22 && minor >= 16);
  if (supported) {
    return { id: 'node', status: 'ok', summary: `Node.js v${normalized} (>= 22.16 required)` };
  }
  return {
    id: 'node',
    status: 'error',
    summary: `Node.js v${normalized} is below the required 22.16 minimum for built-in SQLite FTS5`,
    fix: 'Upgrade Node.js to v22.16+ (or Node 24 LTS).',
  };
}

function checkIndex(config: AppConfig): {
  readonly check: DoctorCheck;
  readonly isRegularFile: boolean;
} {
  const shape = inspectPathShape(config.indexPath);
  if (shape.kind === 'missing') {
    return {
      isRegularFile: false,
      check: {
        id: 'index',
        status: 'warn',
        summary: `No local index found at ${config.indexPath}`,
        fix: 'Run `cfr-free update` (or `cfr-free demo` for instant offline demo mode).',
      },
    };
  }
  if (shape.kind === 'not-a-regular-file') {
    return {
      isRegularFile: false,
      check: {
        id: 'index',
        status: 'error',
        summary: `Index path is not a regular file: ${config.indexPath}`,
        fix: 'Point CFR_INDEX_PATH to a SQLite file, not a directory or special file.',
      },
    };
  }
  if (shape.kind === 'unreadable') {
    return {
      isRegularFile: false,
      check: {
        id: 'index',
        status: 'error',
        summary: `Index path could not be inspected: ${shape.detail}`,
        fix: 'Check filesystem permissions on CFR_INDEX_PATH.',
      },
    };
  }

  // Which sidecars sit beside the index decides HOW it is opened:
  //
  //  - none: the immutable (evidence) open reads the database file and
  //    creates NOTHING beside it. SQLite's ordinary read-only open creates
  //    a `-wal` and a `-shm` and leaves them behind, and those leftovers
  //    are what make a later `cfr-free compare` refuse a healthy index.
  //  - some: a program is (or was) using this index in WAL mode. The
  //    ordinary read-only open reads the committed WAL data, and the
  //    sidecars belong to that program, not to this command.
  const before = sidecarsBeside(config.indexPath);
  let store: Store | undefined;
  try {
    store = Store.open(config.indexPath, { readOnly: before.size === 0 ? true : 'live' });
    const summary = store.storeSummary();
    const titlesLabel =
      summary.titles.length > 0 ? `${summary.titles.length} title(s)` : '0 titles';
    return {
      isRegularFile: true,
      check: {
        id: 'index',
        status: summary.provisions > 0 ? 'ok' : 'warn',
        summary: `Index readable: ${summary.provisions} provision(s) across ${titlesLabel}`,
        ...(summary.provisions === 0
          ? { fix: 'Run `cfr-free update` to populate provisions.' }
          : {}),
      },
    };
  } catch (error) {
    if (error instanceof SchemaVersionError) {
      return { isRegularFile: true, check: schemaVersionCheck(error.version) };
    }
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof ForeignDatabaseError) {
      // The file is NOT damaged: it is a SQLite database that is not a
      // cfr-free index, so telling the reader to delete it would throw
      // away a file that is fine. The inspection command comes first.
      return {
        isRegularFile: true,
        check: {
          id: 'index',
          status: 'error',
          summary: `Index failed integrity/open check: ${message}`,
          fix:
            'The file is a SQLite database, but not a cfr-free index — it is not damaged, so ' +
            'do not delete it. Run `cfr-free verify` to inspect it, or point CFR_INDEX_PATH ' +
            'at the cfr-free index (`cfr-free update` creates one).',
        },
      };
    }
    return {
      isRegularFile: true,
      check: {
        id: 'index',
        status: 'error',
        summary: `Index failed integrity/open check: ${message}`,
        fix:
          'Remove the damaged file and run `cfr-free update` to rebuild the index from eCFR ' +
          '(the open that rebuilds it refuses a file it cannot read).',
      },
    };
  } finally {
    // Closing the store is all this check does to the files beside the
    // index: NO sidecar is ever removed.
    //
    // A `-wal` and a `-shm` beside the index belong to a program that may
    // be using it right now — a running server, a refresh worker — and
    // this check cannot tell that program's sidecars from its own: a
    // program that STARTS while the check runs leaves the same two files
    // beside the index, and unlinking them would pull the wal-index out
    // from under it. A snapshot of the directory taken before the check is
    // not enough either: it says which sidecars existed THEN, not whose
    // they are. The check creates nothing beside the index — the immutable
    // open above creates nothing — so there is nothing of ours to clean
    // up either.
    store?.close();
  }
}

/**
 * The verdict for an index whose schema version is not the one this build
 * reads.
 *
 * An OLDER file is NOT damaged: the serving startup paths (and
 * `cfr-free update`) adopt it in place, transactionally, keeping every
 * provision (issue #383). Calling it corrupt — and telling the reader to
 * delete it — loses a working index for nothing, so the check says what is
 * true and names the command that really upgrades the file.
 *
 * A NEWER file is the other case: this build cannot read it at all, and no
 * command of this build will.
 */
function schemaVersionCheck(version: number): DoctorCheck {
  if (version < SCHEMA_VERSION) {
    return {
      id: 'index',
      status: 'warn',
      summary:
        `Index was written by an older cfr-free (schema version ${version}; this build reads ` +
        `version ${SCHEMA_VERSION}) — the file is not damaged and needs no rebuild`,
      fix:
        'Run `cfr-free update` to upgrade it in place: it adopts the file before it syncs, ' +
        'so every provision is kept.',
    };
  }
  return {
    id: 'index',
    status: 'error',
    summary:
      `Index was written by a newer cfr-free (schema version ${version}; this build reads ` +
      `version ${SCHEMA_VERSION}) — this build cannot read it`,
    fix: 'Upgrade cfr-free to a release that reads this index, or point CFR_INDEX_PATH at one it can read.',
  };
}

/** The SQLite sidecars that sit beside an index file. */
const SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const;

/** Which sidecars exist beside `indexPath` right now. */
function sidecarsBeside(indexPath: string): ReadonlySet<string> {
  const present = new Set<string>();
  for (const suffix of SIDECAR_SUFFIXES) {
    if (existsSync(indexPath + suffix)) present.add(suffix);
  }
  return present;
}

function checkPermissions(indexPath: string, platform: NodeJS.Platform): DoctorCheck {
  if (platform === 'win32') {
    return { id: 'permissions', status: 'ok', summary: 'POSIX mode check skipped on Windows' };
  }
  try {
    const mode = statSync(indexPath).mode & 0o777;
    const modeStr = `0${mode.toString(8).padStart(3, '0')}`;
    if ((mode & 0o077) !== 0) {
      return {
        id: 'permissions',
        status: 'warn',
        summary: `Index file mode is ${modeStr} (accessible to group or other users)`,
        fix: `Restrict permissions with \`chmod 600 "${indexPath}"\`.`,
      };
    }
    return {
      id: 'permissions',
      status: 'ok',
      summary: `Index file mode is ${modeStr} (owner-restricted)`,
    };
  } catch {
    return { id: 'permissions', status: 'warn', summary: 'Could not read index file permissions' };
  }
}

type McpProbeResult = 'configured' | 'absent' | 'malformed';

function entryMentionsCfr(key: string, entry: unknown): boolean {
  if (/cfr-free|sureforge-cfr/i.test(key)) return true;
  if (typeof entry !== 'object' || entry === null) return false;
  const record = entry as Record<string, unknown>;
  const command = typeof record['command'] === 'string' ? record['command'] : '';
  const args = Array.isArray(record['args'])
    ? record['args'].filter((a): a is string => typeof a === 'string').join(' ')
    : '';
  return /cfr-free|sureforge-cfr/i.test(`${command} ${args}`);
}

function inspectMcpConfig(filePath: string): McpProbeResult {
  const shape = inspectPathShape(filePath);
  if (shape.kind !== 'regular-file') return 'absent';
  try {
    const stat = statSync(filePath);
    if (stat.size > MAX_MCP_CONFIG_BYTES) return 'malformed';
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) return 'malformed';
    const root = parsed as Record<string, unknown>;
    for (const containerKey of ['mcpServers', 'servers']) {
      const container = root[containerKey];
      if (typeof container !== 'object' || container === null || Array.isArray(container)) continue;
      for (const [key, entry] of Object.entries(container as Record<string, unknown>)) {
        if (entryMentionsCfr(key, entry)) return 'configured';
      }
    }
    return 'absent';
  } catch {
    return 'malformed';
  }
}

function checkMcpClients(homeDir: string, cwd: string, platform: NodeJS.Platform): DoctorCheck {
  const pathOpts = { cwd, homedir: homeDir, platform };
  const candidates: ReadonlyArray<{ readonly name: string; readonly file: string }> = [
    {
      name: 'Cursor (workspace)',
      file: clientConfigPath('cursor', { ...pathOpts, workspace: true }),
    },
    {
      name: 'Cursor (global)',
      file: clientConfigPath('cursor', { ...pathOpts, workspace: false }),
    },
    { name: 'Cursor (home)', file: path.join(homeDir, '.cursor', 'mcp.json') },
    { name: 'VS Code (workspace)', file: clientConfigPath('vscode', pathOpts) },
    { name: 'Windsurf', file: clientConfigPath('windsurf', pathOpts) },
    { name: 'Claude Desktop', file: clientConfigPath('claude', pathOpts) },
  ];
  const configured: string[] = [];
  const malformed: string[] = [];
  for (const candidate of candidates) {
    const result = inspectMcpConfig(candidate.file);
    if (result === 'configured') configured.push(candidate.name);
    else if (result === 'malformed') malformed.push(candidate.name);
  }
  if (configured.length > 0 && malformed.length === 0) {
    return {
      id: 'mcp_clients',
      status: 'ok',
      summary: `MCP server entry detected in: ${configured.join(', ')}`,
    };
  }
  if (malformed.length > 0) {
    const configuredNote =
      configured.length > 0 ? ` (configured in: ${configured.join(', ')})` : '';
    return {
      id: 'mcp_clients',
      status: 'warn',
      summary: `Malformed MCP config JSON in: ${malformed.join(', ')}${configuredNote}`,
      fix: 'Repair the invalid JSON file or re-run `cfr-free mcp install --client claude|cursor|windsurf|vscode`.',
    };
  }
  return {
    id: 'mcp_clients',
    status: 'warn',
    summary: 'No MCP client configuration detected for cfr-free',
    fix: 'Run `cfr-free mcp install --client claude|cursor|windsurf|vscode`.',
  };
}

/** Run offline environment, index, permissions, and MCP readiness diagnostics. */
export function runDoctorCommand(config: AppConfig, env: DoctorEnvironment = {}): DoctorReport {
  const nodeVersion = env.nodeVersion ?? process.versions.node;
  const homeDir = env.homeDir ?? os.homedir();
  const cwd = env.cwd ?? process.cwd();
  const platform = env.platform ?? process.platform;

  const checks: DoctorCheck[] = [checkNodeVersion(nodeVersion)];
  const indexResult = checkIndex(config);
  checks.push(indexResult.check);
  if (indexResult.isRegularFile) {
    checks.push(checkPermissions(config.indexPath, platform));
  }
  checks.push(checkMcpClients(homeDir, cwd, platform));

  return {
    ok: checks.every((check) => check.status !== 'error'),
    checks,
  };
}

/** Format a doctor report for terminal display. */
export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [
    report.ok ? 'cfr-free doctor: ready' : 'cfr-free doctor: action required',
  ];
  for (const check of report.checks) {
    const badge = check.status === 'ok' ? 'OK' : check.status === 'warn' ? 'WARN' : 'ERROR';
    lines.push(`  [${badge}] ${check.id}: ${check.summary}`);
    if (check.fix !== undefined) {
      lines.push(`         fix: ${check.fix}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
