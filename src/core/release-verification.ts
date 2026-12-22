/**
 * Post-publish verification of one exact npm release (issue #383).
 *
 * Publishing is not the same as being installable: the registry can serve
 * metadata before the tarball (a stale 404 behind a cache), and a published
 * package can be broken while its metadata looks fine. So the version is
 * verified AFTER publication, from the public registry with a fresh cache,
 * and only then announced.
 *
 * The orchestration lives here, as pure functions over INJECTED steps, so
 * the retry policy, the integrity check and the fallback report are tested
 * offline; `scripts/verify-published.mjs` supplies the real registry,
 * install and handshake steps.
 */

/** Where a version's verified GitHub release tarball lives (the fallback). */
export function releaseTarballUrl(version: string): string {
  return `https://github.com/SureForgeTech/sureforge-cfr/releases/download/v${version}/cfr-free-${version}.tgz`;
}

/** The registry metadata this check reads. */
export interface PublishedMetadata {
  /** The canonical tarball URL the registry advertises. */
  readonly tarball: string;
  /** Subresource integrity, e.g. `sha512-<base64>`. */
  readonly integrity?: string | undefined;
  /** The legacy sha1 hex digest, when the registry still reports one. */
  readonly shasum?: string | undefined;
}

/**
 * Validate the registry's document for an exact version.
 *
 * The version must be the one asked for: npm's `latest` tag can point
 * elsewhere, and verifying a different version than announced would prove
 * nothing about the release.
 */
export function parsePublishedMetadata(version: string, body: unknown): PublishedMetadata {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new Error('registry response is not an object');
  }
  const document = body as Record<string, unknown>;
  if (document['version'] !== version) {
    throw new Error(
      `registry reports version ${String(document['version'])}, not ${version} (a stale latest?)`,
    );
  }
  const dist = document['dist'];
  if (typeof dist !== 'object' || dist === null || Array.isArray(dist)) {
    throw new Error('registry response has no dist object');
  }
  const fields = dist as Record<string, unknown>;
  const tarball = fields['tarball'];
  if (typeof tarball !== 'string' || !/^https:\/\//.test(tarball)) {
    throw new Error('registry response has no https tarball URL');
  }
  return {
    tarball,
    ...(typeof fields['integrity'] === 'string' ? { integrity: fields['integrity'] } : {}),
    ...(typeof fields['shasum'] === 'string' ? { shasum: fields['shasum'] } : {}),
  };
}

/** Decode the registry's `sha512-<base64>` integrity into a hex digest. */
export function integrityDigest(integrity: string): { algorithm: 'sha512' | 'sha1'; hex: string } {
  const sha512 = /^sha512-([A-Za-z0-9+/]+={0,2})$/.exec(integrity);
  if (sha512 !== null) {
    return { algorithm: 'sha512', hex: Buffer.from(sha512[1] ?? '', 'base64').toString('hex') };
  }
  const sha1 = /^sha1-([A-Za-z0-9+/]+={0,2})$/.exec(integrity);
  if (sha1 !== null) {
    return { algorithm: 'sha1', hex: Buffer.from(sha1[1] ?? '', 'base64').toString('hex') };
  }
  throw new Error(`unsupported integrity form: ${integrity.slice(0, 16)}…`);
}

/**
 * Compare the downloaded bytes with the registry's recorded digests.
 *
 * `digest(algorithm, bytes)` is injected so the check is testable without
 * hashing real tarballs; the script passes node:crypto. A mismatch means
 * the bytes are not the ones the registry describes, and installing them
 * would verify nothing.
 */
export function verifyTarballIntegrity(
  bytes: Uint8Array,
  metadata: PublishedMetadata,
  digest: (algorithm: 'sha512' | 'sha1', bytes: Uint8Array) => string,
): void {
  if (metadata.integrity !== undefined) {
    const expected = integrityDigest(metadata.integrity);
    const actual = digest(expected.algorithm, bytes);
    if (actual !== expected.hex) {
      throw new Error(`tarball ${expected.algorithm} does not match the registry integrity`);
    }
  }
  if (metadata.shasum !== undefined) {
    const actual = digest('sha1', bytes);
    if (actual !== metadata.shasum.toLowerCase()) {
      throw new Error('tarball sha1 does not match the registry shasum');
    }
  }
}

export interface RetryOptions {
  /** Total attempts, first one included (default 5). */
  readonly attempts?: number;
  /** Delay between attempts in ms (default 2000, linear backoff). */
  readonly delayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Called before each wait with the failed attempt's error and its number. */
  readonly onRetry?: (error: unknown, attempt: number) => void;
}

/**
 * Run `task`, retrying a FAILURE with linear backoff.
 *
 * Registry propagation is eventually consistent: a just-published version
 * can 404 for a while, so a single attempt is not evidence of a broken
 * release. The attempts are bounded so a genuinely missing version fails
 * instead of retrying forever; the last error is the one reported.
 */
export async function withBoundedRetry<T>(
  task: () => Promise<T>,
  options: RetryOptions = {},
): Promise<{ value: T; attempts: number }> {
  const attempts = options.attempts ?? 5;
  const delayMs = options.delayMs ?? 2000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return { value: await task(), attempts: attempt };
    } catch (error) {
      lastError = error;
      if (attempt === attempts) break;
      options.onRetry?.(error, attempt);
      await sleep(delayMs * attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** The steps the verification runs, each injected (the script wires the real ones). */
export interface PublishedVerificationDeps {
  /** GET the registry document for the exact version (already parsed to JSON). */
  readonly fetchMetadata: () => Promise<unknown>;
  /** Download the tarball at that URL into fresh temp storage. */
  readonly downloadTarball: (url: string) => Promise<Uint8Array>;
  /** Install exactly these bytes into an isolated prefix and return its bin path. */
  readonly installTarball: (bytes: Uint8Array) => Promise<string>;
  /** Run the installed CLI's `version` and return what it printed. */
  readonly cliVersion: (bin: string) => Promise<string>;
  /** Start the installed MCP server over stdio against an offline index and list its tools. */
  readonly mcpToolNames: (bin: string) => Promise<readonly string[]>;
  /** Hash bytes with the named algorithm (node:crypto in the script). */
  readonly digest: (algorithm: 'sha512' | 'sha1', bytes: Uint8Array) => string;
  readonly retry?: RetryOptions;
}

export interface PublishedVerificationResult {
  readonly ok: boolean;
  readonly version: string;
  /** Why it failed, or null on success. */
  readonly failure: string | null;
  /** The install fallback announced when verification fails (and shown on success). */
  readonly fallbackUrl: string;
  /** Which step failed, for the report. */
  readonly failedStep: 'registry' | 'download' | 'integrity' | 'install' | 'cli' | 'mcp' | null;
  readonly attempts: number;
}

/**
 * Verify the exact version end to end: registry metadata (with bounded
 * retry, because propagation is eventual), tarball integrity, an isolated
 * install, the CLI version and the MCP handshake.
 *
 * Every failure is reported, with the verified GitHub release tarball as
 * the install fallback: a broken registry route must not leave the reader
 * with nothing.
 */
export async function verifyPublishedVersion(
  version: string,
  deps: PublishedVerificationDeps,
): Promise<PublishedVerificationResult> {
  const fallbackUrl = releaseTarballUrl(version);
  let failedStep: PublishedVerificationResult['failedStep'] = 'registry';
  let attempts = 0;
  try {
    const fetched = await withBoundedRetry(deps.fetchMetadata, { ...deps.retry });
    attempts = fetched.attempts;
    const metadataBody = fetched.value;
    const metadata = parsePublishedMetadata(version, metadataBody);
    failedStep = 'download';
    const bytes = await deps.downloadTarball(metadata.tarball);
    failedStep = 'integrity';
    verifyTarballIntegrity(bytes, metadata, deps.digest);
    failedStep = 'install';
    const bin = await deps.installTarball(bytes);
    failedStep = 'cli';
    const printed = (await deps.cliVersion(bin)).trim();
    if (printed !== version) {
      throw new Error(`installed CLI reports version ${JSON.stringify(printed)}, not ${version}`);
    }
    failedStep = 'mcp';
    const tools = await deps.mcpToolNames(bin);
    for (const required of ['search_regulations', 'get_section']) {
      if (!tools.includes(required)) throw new Error(`MCP handshake did not list ${required}`);
    }
    return { ok: true, version, failure: null, fallbackUrl, failedStep: null, attempts };
  } catch (error) {
    return {
      ok: false,
      version,
      failure: `${failedStep}: ${error instanceof Error ? error.message : String(error)}`,
      fallbackUrl,
      failedStep,
      attempts,
    };
  }
}

/** Render the result for a terminal: the verdict, and the fallback on failure. */
export function formatPublishedVerification(result: PublishedVerificationResult): string {
  if (result.ok) {
    return `verified cfr-free ${result.version} from the public registry (integrity, CLI version, MCP handshake)\n`;
  }
  return (
    [
      `could NOT verify cfr-free ${result.version} from the public registry`,
      `  failure: ${result.failure ?? 'unknown'}`,
      `  install fallback (verified GitHub release tarball):`,
      `    npm install -g ${result.fallbackUrl}`,
    ].join('\n') + '\n'
  );
}
