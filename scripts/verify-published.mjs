#!/usr/bin/env node
/**
 * Verify one EXACT published release, from the public npm registry.
 *
 * Publishing is not the same as being installable. This script checks the
 * exact version after publication, with a FRESH cache and an isolated
 * install: the registry document, the tarball's integrity, the installed
 * CLI's own version and an MCP stdio handshake against an offline index.
 * On any failure it reports the failure and the verified GitHub release
 * tarball as the install fallback.
 *
 * Usage: npm run verify:published -- <version>
 */

import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

/** A plain dotted release version (digits and dots, optional -prerelease). */
function isExactVersion(value) {
  const core = value.split('-')[0] ?? '';
  const parts = core.split('.');
  return (
    parts.length === 3 &&
    parts.every((part) => part.length > 0 && [...part].every((c) => c >= '0' && c <= '9'))
  );
}

const version = process.argv[2];
if (!version || !isExactVersion(version)) {
  console.error('Usage: npm run verify:published -- <exact version>');
  process.exit(2);
}

const REGISTRY = `https://registry.npmjs.org/cfr-free/${version}`;
const tempRoot = mkdtempSync(join(tmpdir(), `cfr-free-published-${version}-`));
const npmCli = process.env.npm_execpath;

function npm(cwd, args, capture = false) {
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
    // A fresh cache per run: a cached 404 or a cached tarball is exactly
    // what the verification must not trust.
    env: { ...process.env, npm_config_cache: join(tempRoot, 'npm-cache') },
    timeout: 300_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`npm ${args[0]} exited ${result.status}`);
  return result.stdout;
}

async function download(url) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`tarball download answered HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function cliVersion(bin) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, 'version'], { encoding: 'utf8' });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(out) : reject(new Error(`cfr-free version exited ${code}`)),
    );
  });
}

async function mcpToolNames(bin) {
  const { openDemoStore } = await import(
    pathToFileURL(
      join(tempRoot, 'prefix', 'node_modules', 'cfr-free', 'dist', 'core', 'demo-data.js'),
    )
  );
  const database = join(tempRoot, 'fixture.sqlite');
  const store = openDemoStore();
  try {
    store.setMeta('synced_at', new Date().toISOString());
    store.backupTo(database);
  } finally {
    store.close();
  }
  const client = new Client({ name: 'cfr-free-published-check', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin, 'mcp'],
    env: { CFR_INDEX_PATH: database, CFR_AUTO_SYNC: '0', CFR_REFRESH_HOURS: '0' },
  });
  try {
    await client.connect(transport, { timeout: 20_000 });
    const { tools } = await client.listTools(undefined, { timeout: 20_000 });
    return tools.map(({ name }) => name);
  } finally {
    await transport.close();
  }
}

const { verifyPublishedVersion, formatPublishedVerification } = await import(
  pathToFileURL(join(import.meta.dirname, '..', 'dist', 'core', 'release-verification.js'))
);

try {
  const result = await verifyPublishedVersion(version, {
    fetchMetadata: async () => {
      const response = await fetch(REGISTRY, { cache: 'no-store' });
      if (!response.ok) throw new Error(`registry answered HTTP ${response.status}`);
      return response.json();
    },
    downloadTarball: download,
    installTarball: async (bytes) => {
      const prefix = join(tempRoot, 'prefix');
      writeFileSync(join(tempRoot, 'candidate.tgz'), bytes);
      npm(tempRoot, [
        'install',
        '--prefix',
        prefix,
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        join(tempRoot, 'candidate.tgz'),
      ]);
      return join(prefix, 'node_modules', 'cfr-free', 'dist', 'cli.js');
    },
    cliVersion,
    mcpToolNames,
    digest: (algorithm, bytes) => createHash(algorithm).update(bytes).digest('hex'),
    retry: {
      attempts: 6,
      delayMs: 5_000,
      onRetry: (error, attempt) =>
        console.error(`registry attempt ${attempt} failed (${error.message}); retrying…`),
    },
  });
  process.stdout.write(formatPublishedVerification(result));
  process.exitCode = result.ok ? 0 : 1;
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
