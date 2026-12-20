import { existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { Store } from '../core/store.js';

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

function parseSemver(version: string): readonly [number, number, number] {
  const clean = version.replace(/^v/, '').split('-')[0] ?? '0.0.0';
  const [maj = '0', min = '0', pat = '0'] = clean.split('.');
  return [Number(maj) || 0, Number(min) || 0, Number(pat) || 0];
}

function checkNodeVersion(version: string): DoctorCheck {
  const [major, minor] = parseSemver(version);
  const supported = major > 22 || (major === 22 && minor >= 16);
  if (supported) {
    return { id: 'node', status: 'ok', summary: `Node.js v${version} (>= 22.16 required)` };
  }
  return {
    id: 'node',
    status: 'error',
    summary: `Node.js v${version} is below the required 22.16 minimum for built-in SQLite FTS5`,
    fix: 'Upgrade Node.js to v22.16+ (or Node 24 LTS).',
  };
}

function checkIndex(config: AppConfig): {
  readonly check: DoctorCheck;
  readonly exists: boolean;
} {
  if (!existsSync(config.indexPath)) {
    return {
      exists: false,
      check: {
        id: 'index',
        status: 'warn',
        summary: `No local index found at ${config.indexPath}`,
        fix: 'Run `cfr-free sync` (or `cfr-free demo` for instant offline demo mode).',
      },
    };
  }
  let store: Store | undefined;
  try {
    store = Store.open(config.indexPath);
    const summary = store.storeSummary();
    const titlesLabel =
      summary.titles.length > 0 ? `${summary.titles.length} title(s)` : '0 titles';
    return {
      exists: true,
      check: {
        id: 'index',
        status: summary.provisions > 0 ? 'ok' : 'warn',
        summary: `Index readable: ${summary.provisions} provision(s) across ${titlesLabel}`,
        ...(summary.provisions === 0 ? { fix: 'Run `cfr-free sync` to populate provisions.' } : {}),
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      exists: true,
      check: {
        id: 'index',
        status: 'error',
        summary: `Index failed integrity/open check: ${message}`,
        fix: 'Run `cfr-free verify` to inspect, or remove the corrupted file and run `cfr-free sync`.',
      },
    };
  } finally {
    store?.close();
  }
}

function checkPermissions(indexPath: string, platform: NodeJS.Platform): DoctorCheck {
  if (platform === 'win32') {
    return { id: 'permissions', status: 'ok', summary: 'POSIX mode check skipped on Windows' };
  }
  try {
    const mode = statSync(indexPath).mode & 0o777;
    if ((mode & 0o004) !== 0) {
      return {
        id: 'permissions',
        status: 'warn',
        summary: `Index file mode is 0${mode.toString(8)} (world-readable)`,
        fix: `Restrict permissions with \`chmod 600 "${indexPath}"\`.`,
      };
    }
    return {
      id: 'permissions',
      status: 'ok',
      summary: `Index file mode is 0${mode.toString(8)} (owner-restricted)`,
    };
  } catch {
    return { id: 'permissions', status: 'warn', summary: 'Could not read index file permissions' };
  }
}

function hasCfrMcpEntry(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  try {
    const raw = readFileSync(filePath, 'utf8');
    return /cfr-free|sureforge-cfr/i.test(raw);
  } catch {
    return false;
  }
}

function checkMcpClients(homeDir: string, cwd: string): DoctorCheck {
  const candidates: ReadonlyArray<{ readonly name: string; readonly file: string }> = [
    { name: 'Cursor', file: path.join(homeDir, '.cursor', 'mcp.json') },
    { name: 'VS Code (workspace)', file: path.join(cwd, '.vscode', 'mcp.json') },
    {
      name: 'Claude Desktop (macOS)',
      file: path.join(
        homeDir,
        'Library',
        'Application Support',
        'Claude',
        'claude_desktop_config.json',
      ),
    },
    {
      name: 'Claude Desktop (Linux)',
      file: path.join(homeDir, '.config', 'Claude', 'claude_desktop_config.json'),
    },
  ];
  const configured = candidates.filter((c) => hasCfrMcpEntry(c.file)).map((c) => c.name);
  if (configured.length > 0) {
    return {
      id: 'mcp_clients',
      status: 'ok',
      summary: `MCP server entry detected in: ${configured.join(', ')}`,
    };
  }
  return {
    id: 'mcp_clients',
    status: 'warn',
    summary: 'No MCP client configuration detected for cfr-free',
    fix: 'Run `cfr-free mcp install --client claude-desktop|cursor|vscode`.',
  };
}

/** Run offline environment, index, permissions, and MCP readiness diagnostics. */
export function runDoctorCommand(config: AppConfig, env: DoctorEnvironment = {}): DoctorReport {
  const nodeVersion = env.nodeVersion ?? process.versions.node;
  const homeDir = env.homeDir ?? os.homedir();
  const cwd = env.cwd ?? process.cwd();
  const platform = env.platform ?? process.platform;

  const checks: DoctorCheck[] = [checkNodeVersion(nodeVersion)];
  const permissionsCheck = existsSync(config.indexPath)
    ? checkPermissions(config.indexPath, platform)
    : undefined;
  const indexResult = checkIndex(config);
  checks.push(indexResult.check);
  if (permissionsCheck !== undefined) {
    checks.push(permissionsCheck);
  }
  checks.push(checkMcpClients(homeDir, cwd));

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
