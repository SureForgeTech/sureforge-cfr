import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  accessSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [tarballArg, sbomArg, ...extra] = process.argv.slice(2);
if (!tarballArg || !sbomArg || extra.length > 0 || !process.env.npm_execpath) {
  console.error('Usage: npm run verify:consumer -- <cfr-free.tgz> <sbom.cdx.json>');
  process.exit(2);
}

const tarball = resolve(tarballArg);
const sbom = resolve(sbomArg);
const npmCli = process.env.npm_execpath;

function npm(cwd, args, capture = false) {
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
    timeout: 120_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('npm ' + args[0] + ' exited ' + result.status);
  return result.stdout;
}

async function seedDemo(packagePath, database) {
  const { openDemoStore } = await import(
    pathToFileURL(join(packagePath, 'dist/core/demo-data.js'))
  );
  const store = openDemoStore();
  try {
    store.setMeta('synced_at', new Date().toISOString());
    store.backupTo(database);
  } finally {
    store.close();
  }
}

async function smoke(entryPoint, database, version) {
  const client = new Client({ name: 'cfr-free-release-smoke', version: '1.0.0' });
  // Reject any attempted upstream fetch while exercising the offline reads.
  const fetchGuard =
    'data:text/javascript,' +
    encodeURIComponent(
      'globalThis.fetch = () => { throw new Error("unexpected network fetch"); };',
    );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', fetchGuard, entryPoint, 'mcp'],
    env: { CFR_INDEX_PATH: database, CFR_AUTO_SYNC: '0', CFR_REFRESH_HOURS: '0' },
  });
  try {
    await client.connect(transport, { timeout: 15_000 });
    assert.equal(client.getServerVersion()?.version, version);
    const { tools } = await client.listTools(undefined, { timeout: 15_000 });
    assert(tools.some(({ name }) => name === 'search_regulations'));
    assert(tools.some(({ name }) => name === 'get_section'));
    const search = await client.callTool(
      { name: 'search_regulations', arguments: { query: '38 CFR 4.130' } },
      undefined,
      { timeout: 15_000 },
    );
    assert.equal(Boolean(search.isError), false);
    const hit = search.structuredContent?.hits?.[0];
    assert.equal(hit?.citation, '4.130');
    const section = await client.callTool(
      { name: 'get_section', arguments: { citation: hit.citationDisplay } },
      undefined,
      { timeout: 15_000 },
    );
    assert.equal(Boolean(section.isError), false);
    assert.equal(section.structuredContent?.citation, hit.citation);
    assert.equal(section.structuredContent?.sourceUrlAtIndexDate, hit.sourceUrlAtIndexDate);
    assert.match(
      hit.sourceUrlAtIndexDate,
      /^https:\/\/www\.ecfr\.gov\/on\/\d{4}-\d{2}-\d{2}\/title-38\/section-4\.130$/,
    );
  } finally {
    await transport.close();
  }
}

const temp = mkdtempSync(join(tmpdir(), 'cfr-free-consumer-'));
try {
  copyFileSync(tarball, join(temp, 'candidate.tgz'));
  const manifest = {
    name: 'cfr-free-consumer-smoke',
    version: '1.0.0',
    private: true,
    dependencies: { 'cfr-free': 'file:./candidate.tgz' },
  };
  writeFileSync(join(temp, 'package.json'), JSON.stringify(manifest) + '\n');
  npm(temp, ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund']);
  npm(temp, ['audit', '--omit=dev', '--audit-level=high']);
  npm(temp, ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund']);
  const installed = join(temp, 'node_modules', 'cfr-free');
  const { name, version, bin } = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  assert.equal(name, 'cfr-free');
  assert.equal(typeof version, 'string');
  assert.equal(bin?.[name], 'dist/cli.js');
  const entryPoint = join(installed, bin[name]);
  assert.match(readFileSync(entryPoint, 'utf8'), /^#!\/usr\/bin\/env node\r?\n/);
  const launcher = join(
    temp,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'cfr-free.cmd' : 'cfr-free',
  );
  accessSync(launcher);
  const installedVersion = npm(
    temp,
    ['exec', '--offline', '--yes=false', '--', 'cfr-free', 'version'],
    true,
  );
  assert.equal(installedVersion.trim(), version);
  const database = join(temp, 'fixture.sqlite');
  await seedDemo(installed, database);
  await smoke(entryPoint, database, version);
  const billOfMaterials = npm(temp, ['sbom', '--omit=dev', '--sbom-format=cyclonedx'], true);
  assert(
    JSON.parse(billOfMaterials).components.some(
      (component) => component.name === name && component.version === version,
    ),
  );
  writeFileSync(sbom, billOfMaterials, { flag: 'wx' });
  console.log(
    'Consumer install verified through MCP initialization, search, read and dated citation.',
  );
} finally {
  rmSync(temp, { force: true, recursive: true });
}
