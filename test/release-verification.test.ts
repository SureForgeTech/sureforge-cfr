import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  formatPublishedVerification,
  integrityDigest,
  parsePublishedMetadata,
  releaseTarballUrl,
  verifyPublishedVersion,
  verifyTarballIntegrity,
  withBoundedRetry,
  type PublishedVerificationDeps,
} from '../src/core/release-verification.js';

const VERSION = '0.2.7';
const BYTES = new Uint8Array([1, 2, 3, 4]);
const sha512 = (bytes: Uint8Array): string => createHash('sha512').update(bytes).digest('base64');
const sha1 = (bytes: Uint8Array): string => createHash('sha1').update(bytes).digest('hex');

function metadata(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: VERSION,
    dist: {
      tarball: `https://registry.npmjs.org/cfr-free/-/cfr-free-${VERSION}.tgz`,
      integrity: `sha512-${sha512(BYTES)}`,
      shasum: sha1(BYTES),
      ...overrides,
    },
  };
}

function deps(overrides: Partial<PublishedVerificationDeps> = {}): PublishedVerificationDeps {
  return {
    fetchMetadata: async () => metadata(),
    downloadTarball: async () => BYTES,
    installTarball: async () => '/prefix/dist/cli.js',
    cliVersion: async () => `${VERSION}\n`,
    mcpToolNames: async () => ['search_regulations', 'get_section'],
    digest: (algorithm, bytes) =>
      algorithm === 'sha512'
        ? createHash('sha512').update(bytes).digest('hex')
        : createHash('sha1').update(bytes).digest('hex'),
    ...overrides,
  };
}

describe('releaseTarballUrl', () => {
  it('names the GitHub release asset for the exact version', () => {
    expect(releaseTarballUrl('1.2.3')).toBe(
      'https://github.com/SureForgeTech/sureforge-cfr/releases/download/v1.2.3/cfr-free-1.2.3.tgz',
    );
  });
});

describe('parsePublishedMetadata', () => {
  it('reads the tarball, integrity and shasum for the exact version', () => {
    expect(parsePublishedMetadata(VERSION, metadata())).toEqual({
      tarball: `https://registry.npmjs.org/cfr-free/-/cfr-free-${VERSION}.tgz`,
      integrity: `sha512-${sha512(BYTES)}`,
      shasum: sha1(BYTES),
    });
  });

  it('omits digests the registry no longer reports', () => {
    const parsed = parsePublishedMetadata(VERSION, {
      version: VERSION,
      dist: { tarball: 'https://registry.npmjs.org/x.tgz' },
    });
    expect(parsed).toEqual({ tarball: 'https://registry.npmjs.org/x.tgz' });
  });

  it.each([
    ['a non-object body', 'not an object', /not an object/],
    ['a stale latest', { version: '9.9.9', dist: { tarball: 'https://x/y.tgz' } }, /stale latest/],
    ['a missing dist', { version: VERSION }, /no dist/],
    ['a non-object dist', { version: VERSION, dist: [] }, /no dist/],
    ['a missing tarball', { version: VERSION, dist: {} }, /no https tarball/],
    [
      'a non-https tarball',
      { version: VERSION, dist: { tarball: 'http://x/y.tgz' } },
      /no https tarball/,
    ],
  ])('rejects %s', (_label, body, message) => {
    expect(() => parsePublishedMetadata(VERSION, body)).toThrow(message);
  });
});

describe('integrityDigest', () => {
  it('decodes sha512 and sha1 forms', () => {
    const bytes = Buffer.from('abc');
    expect(
      integrityDigest(`sha512-${createHash('sha512').update(bytes).digest('base64')}`),
    ).toEqual({
      algorithm: 'sha512',
      hex: createHash('sha512').update(bytes).digest('hex'),
    });
    expect(integrityDigest(`sha1-${createHash('sha1').update(bytes).digest('base64')}`)).toEqual({
      algorithm: 'sha1',
      hex: createHash('sha1').update(bytes).digest('hex'),
    });
  });

  it('rejects an unsupported form', () => {
    expect(() => integrityDigest('md5-abc')).toThrow(/unsupported integrity/);
    expect(() => integrityDigest('sha512-not!base64')).toThrow(/unsupported integrity/);
  });
});

describe('verifyTarballIntegrity', () => {
  const digest = (algorithm: 'sha512' | 'sha1', bytes: Uint8Array): string =>
    algorithm === 'sha512'
      ? createHash('sha512').update(bytes).digest('hex')
      : createHash('sha1').update(bytes).digest('hex');

  it('accepts matching integrity and shasum', () => {
    expect(() =>
      verifyTarballIntegrity(
        BYTES,
        { tarball: 'https://x', integrity: `sha512-${sha512(BYTES)}`, shasum: sha1(BYTES) },
        digest,
      ),
    ).not.toThrow();
  });

  it('checks each digest independently and case-folds the shasum', () => {
    expect(() =>
      verifyTarballIntegrity(
        BYTES,
        { tarball: 'https://x', shasum: sha1(BYTES).toUpperCase() },
        digest,
      ),
    ).not.toThrow();
  });

  it('rejects a tampered tarball for integrity and for shasum', () => {
    expect(() =>
      verifyTarballIntegrity(
        BYTES,
        { tarball: 'https://x', integrity: `sha512-${sha512(new Uint8Array([9]))}` },
        digest,
      ),
    ).toThrow(/sha512 does not match/);
    expect(() =>
      verifyTarballIntegrity(
        BYTES,
        { tarball: 'https://x', shasum: sha1(new Uint8Array([9])) },
        digest,
      ),
    ).toThrow(/sha1 does not match/);
  });
});

describe('withBoundedRetry', () => {
  it('returns the first success with its attempt number', async () => {
    let calls = 0;
    const result = await withBoundedRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error(`flaky ${calls}`);
        return 'ok';
      },
      { attempts: 5, sleep: async () => undefined },
    );
    expect(result).toEqual({ value: 'ok', attempts: 3 });
  });

  it('backs off linearly and reports each retry', async () => {
    const waits: number[] = [];
    const retried: string[] = [];
    await expect(
      withBoundedRetry(
        async () => {
          throw new Error('down');
        },
        {
          attempts: 3,
          delayMs: 10,
          sleep: async (ms) => {
            waits.push(ms);
          },
          onRetry: (error, attempt) => retried.push(`${attempt}:${(error as Error).message}`),
        },
      ),
    ).rejects.toThrow('down');
    expect(waits).toEqual([10, 20]);
    expect(retried).toEqual(['1:down', '2:down']);
  });

  it('wraps a non-Error failure', async () => {
    await expect(
      withBoundedRetry(async () => Promise.reject('plain'), { attempts: 1 }),
    ).rejects.toThrow('plain');
  });
});

describe('verifyPublishedVersion', () => {
  it('verifies registry, integrity, install, CLI version and MCP handshake', async () => {
    const result = await verifyPublishedVersion(VERSION, deps());
    expect(result).toMatchObject({
      ok: true,
      version: VERSION,
      failure: null,
      failedStep: null,
      attempts: 1,
      fallbackUrl: releaseTarballUrl(VERSION),
    });
    expect(formatPublishedVerification(result)).toContain('verified cfr-free 0.2.7');
  });

  it('retries a not-yet-propagated registry entry and reports the attempt count', async () => {
    let calls = 0;
    const result = await verifyPublishedVersion(
      VERSION,
      deps({
        fetchMetadata: async () => {
          calls += 1;
          if (calls < 3) throw new Error('HTTP 404');
          return metadata();
        },
        retry: { attempts: 4, sleep: async () => undefined },
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(3);
  });

  it.each([
    [
      'registry',
      { fetchMetadata: async () => ({ version: '9.9.9', dist: {} }) },
      /registry reports version 9.9.9/,
      'registry',
    ],
    [
      'download',
      {
        downloadTarball: async () => {
          throw new Error('HTTP 500');
        },
      },
      /download: HTTP 500/,
      'download',
    ],
    [
      'integrity',
      { downloadTarball: async () => new Uint8Array([9]) },
      /integrity: tarball sha512/,
      'integrity',
    ],
    [
      'install',
      {
        installTarball: async () => {
          throw new Error('EBADPLATFORM');
        },
      },
      /install: EBADPLATFORM/,
      'install',
    ],
    ['cli', { cliVersion: async () => '0.0.0\n' }, /cli: installed CLI reports version/, 'cli'],
    [
      'mcp',
      { mcpToolNames: async () => ['search_regulations'] },
      /mcp: MCP handshake did not list get_section/,
      'mcp',
    ],
  ] as const)(
    'reports a %s failure with the install fallback',
    async (_label, overrides, message, failedStep) => {
      const result = await verifyPublishedVersion(
        VERSION,
        deps({ ...overrides, retry: { attempts: 1 } }),
      );
      expect(result.ok).toBe(false);
      expect(result.failure).toMatch(message);
      expect(result.failedStep).toBe(failedStep);
      const text = formatPublishedVerification(result);
      expect(text).toContain(`could NOT verify cfr-free ${VERSION}`);
      expect(text).toContain(releaseTarballUrl(VERSION));
      expect(text).toContain('npm install -g');
    },
  );
});
