import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { main, parseArgs } from '../src/cli.js';
import { loadConfig } from '../src/config.js';
import { formatDoctorReport, runDoctorCommand } from '../src/commands/doctor.js';
import { openTempStore } from './helpers.js';

const temp = openTempStore();

afterAll(() => temp.cleanup());

describe('cfr-free doctor', () => {
  it('parses doctor flags and rejects unknown arguments', () => {
    expect(parseArgs(['doctor'])).toEqual({ command: 'doctor', json: false });
    expect(parseArgs(['doctor', '--json'])).toEqual({ command: 'doctor', json: true });
    expect(() => parseArgs(['doctor', '--bad'])).toThrow(/unknown option/);
  });

  it('reports ok for a healthy index, supported Node, and configured MCP client', () => {
    const fakeHome = path.join(temp.dir, 'home');
    const cursorDir = path.join(fakeHome, '.cursor');
    mkdirSync(cursorDir, { recursive: true });
    writeFileSync(
      path.join(cursorDir, 'mcp.json'),
      JSON.stringify({ mcpServers: { 'cfr-free': { command: 'cfr-free' } } }),
      'utf8',
    );
    chmodSync(temp.indexPath, 0o600);

    const config = loadConfig({ CFR_INDEX_PATH: temp.indexPath });
    const report = runDoctorCommand(config, {
      nodeVersion: '22.16.0',
      homeDir: fakeHome,
      cwd: temp.dir,
      platform: 'darwin',
    });
    expect(report.ok).toBe(true);
    expect(report.checks.every((check) => check.status === 'ok')).toBe(true);
    const formatted = formatDoctorReport(report);
    expect(formatted).toContain('cfr-free doctor: ready');
    expect(formatted).toContain('[OK] mcp_clients: MCP server entry detected in: Cursor');
  });

  it('reports warnings for missing index, world-readable permissions, and missing MCP config, and error for old Node', () => {
    const emptyHome = path.join(temp.dir, 'empty-home');
    mkdirSync(emptyHome, { recursive: true });

    const missingConfig = loadConfig({ CFR_INDEX_PATH: path.join(temp.dir, 'nope.sqlite') });
    const missingReport = runDoctorCommand(missingConfig, {
      nodeVersion: '20.11.0',
      homeDir: emptyHome,
      cwd: emptyHome,
      platform: 'win32',
    });
    expect(missingReport.ok).toBe(false);
    const text = formatDoctorReport(missingReport);
    expect(text).toContain('cfr-free doctor: action required');
    expect(text).toContain('[ERROR] node:');
    expect(text).toContain('[WARN] index:');
    expect(text).toContain('[WARN] mcp_clients:');

    chmodSync(temp.indexPath, 0o644);
    const permConfig = loadConfig({ CFR_INDEX_PATH: temp.indexPath });
    const permReport = runDoctorCommand(permConfig, {
      nodeVersion: '24.0.0',
      homeDir: emptyHome,
      cwd: emptyHome,
      platform: 'linux',
    });
    expect(permReport.checks.find((c) => c.id === 'permissions')?.status).toBe('warn');
  });

  it('runs end-to-end via CLI with --json output', async () => {
    let out = '';
    const code = await main(['doctor', '--json'], {
      env: { CFR_INDEX_PATH: temp.indexPath },
      out: (chunk) => {
        out += chunk;
      },
      err: () => {},
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(out) as { ok: boolean; checks: Array<{ id: string }> };
    expect(parsed.ok).toBe(true);
    expect(parsed.checks.some((c) => c.id === 'index')).toBe(true);
  });
});
