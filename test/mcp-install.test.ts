import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  clientConfigPath,
  formatMcpSnippet,
  installClientConfig,
  runMcpInstallCommand,
} from '../src/commands/mcp-install.js';
import { CommandError, EXIT } from '../src/exit-codes.js';

describe('mcp-install', () => {
  it('formats snippet with npx command and mcp args', () => {
    const snippet = formatMcpSnippet();
    expect(snippet).toContain('"cfr-free"');
    expect(snippet).toContain('"command": "npx"');
    expect(snippet).toContain('"args": [');
    expect(snippet).toContain('"mcp"');
  });

  it('computes expected paths for cursor, vscode, and windsurf', () => {
    const cwd = '/test/workspace';
    const homedir = '/test/home';
    expect(clientConfigPath('cursor', { cwd, homedir })).toBe(
      path.join(cwd, '.cursor', 'mcp.json'),
    );
    expect(clientConfigPath('vscode', { cwd, homedir })).toBe(
      path.join(cwd, '.vscode', 'mcp.json'),
    );
    expect(clientConfigPath('windsurf', { cwd, homedir })).toBe(
      path.join(homedir, '.codeium', 'windsurf', 'mcp_config.json'),
    );
  });

  it('uses APPDATA for the Claude config on win32', () => {
    const cwd = '/test/workspace';
    const homedir = '/test/home';
    const appData = path.join(homedir, 'AppData2');
    const previous = process.env['APPDATA'];
    process.env['APPDATA'] = appData;
    try {
      expect(clientConfigPath('claude', { cwd, homedir, platform: 'win32' })).toBe(
        path.join(appData, 'Claude', 'claude_desktop_config.json'),
      );
    } finally {
      if (previous === undefined) {
        delete process.env['APPDATA'];
      } else {
        process.env['APPDATA'] = previous;
      }
    }
  });

  it('falls back to homedir/AppData/Roaming for Claude on win32 without APPDATA', () => {
    const cwd = '/test/workspace';
    const homedir = '/test/home';
    const previous = process.env['APPDATA'];
    delete process.env['APPDATA'];
    try {
      expect(clientConfigPath('claude', { cwd, homedir, platform: 'win32' })).toBe(
        path.join(homedir, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json'),
      );
    } finally {
      if (previous !== undefined) {
        process.env['APPDATA'] = previous;
      }
    }
  });

  it('creates target file and injects cfr-free server entry', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-install-'));
    try {
      const target = path.join(tempDir, '.cursor', 'mcp.json');
      const result = installClientConfig('cursor', target);
      expect(result.status).toBe('created');
      expect(result.updated).toBe(true);

      const content = JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>;
      expect(content['mcpServers']).toBeDefined();
      const servers = content['mcpServers'] as Record<string, unknown>;
      expect(servers['cfr-free']).toBeDefined();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('preserves existing servers when updating config', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-preserve-'));
    try {
      const target = path.join(tempDir, 'mcp.json');
      writeFileSync(
        target,
        JSON.stringify({ mcpServers: { other: { command: 'other-cmd' } } }),
        'utf8',
      );
      const result = installClientConfig('cursor', target);
      expect(result.status).toBe('updated');

      const content = JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>;
      const servers = content['mcpServers'] as Record<string, unknown>;
      expect(servers['other']).toEqual({ command: 'other-cmd' });
      expect(servers['cfr-free']).toBeDefined();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('accepts a config whose first byte is a byte-order mark', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-bom-'));
    try {
      const target = path.join(tempDir, 'mcp.json');
      writeFileSync(target, '\uFEFF{"mcpServers":{"other":{"command":"other-cmd"}}}', 'utf8');
      expect(installClientConfig('cursor', target).status).toBe('updated');
      const content = JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>;
      const servers = content['mcpServers'] as Record<string, unknown>;
      expect(servers['other']).toEqual({ command: 'other-cmd' });
      expect(servers['cfr-free']).toBeDefined();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('leaves no temp file behind after a successful write', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-atomic-'));
    try {
      const target = path.join(tempDir, 'mcp.json');
      installClientConfig('cursor', target);
      expect(readdirSync(tempDir)).toEqual(['mcp.json']);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // The directory entry is what a rename publishes, so the rename itself is
  // only durable once the directory has been synced. Both directory tests
  // substitute `node:fs` because the ordering and the failure are not
  // otherwise observable from a passing command.
  it.skipIf(process.platform === 'win32')(
    'flushes the destination directory after the rename',
    async () => {
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-dirsync-'));
      try {
        // The config is a link whose target sits in a sibling directory, so
        // syncing the LINK's directory instead of the target's is visible in
        // the recorded events.
        const tracked = path.join(tempDir, 'tracked');
        const clientDir = path.join(tempDir, 'client');
        mkdirSync(tracked, { recursive: true });
        mkdirSync(clientDir);
        const realConfig = path.join(tracked, 'mcp.json');
        writeFileSync(realConfig, '{"mcpServers":{}}\n', 'utf8');
        const target = path.join(clientDir, 'mcp.json');
        symlinkSync('../tracked/mcp.json', target);
        // The code canonicalizes the link's directory, so compare the real
        // path: on macOS `mkdtemp` hands out `/var/...`, whose real form is
        // `/private/var/...`.
        const trackedReal = realpathSync(tracked);
        const events: string[] = [];

        vi.resetModules();
        vi.doMock('node:fs', async () => {
          const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
          const opened = new Map<number, string>();
          return {
            ...actual,
            openSync: (
              file: Parameters<typeof actual.openSync>[0],
              flags: Parameters<typeof actual.openSync>[1],
              mode?: Parameters<typeof actual.openSync>[2],
            ): number => {
              const fd = actual.openSync(file, flags, mode);
              const label =
                flags === 'r' && file === trackedReal
                  ? 'directory'
                  : flags === 'r'
                    ? 'wrong-directory'
                    : 'temp';
              opened.set(fd, label);
              events.push(`open:${label}`);
              return fd;
            },
            writeFileSync: (
              file: Parameters<typeof actual.writeFileSync>[0],
              data: Parameters<typeof actual.writeFileSync>[1],
              options?: Parameters<typeof actual.writeFileSync>[2],
            ): void => {
              if (typeof file === 'number') events.push('write');
              actual.writeFileSync(file, data, options);
            },
            fsyncSync: (fd: number): void => {
              events.push(`fsync:${opened.get(fd) ?? 'unknown'}`);
              actual.fsyncSync(fd);
            },
            renameSync: (
              from: Parameters<typeof actual.renameSync>[0],
              to: Parameters<typeof actual.renameSync>[1],
            ): void => {
              events.push('rename');
              actual.renameSync(from, to);
            },
          };
        });
        const mocked = await import('../src/commands/mcp-install.js');

        expect(mocked.installClientConfig('cursor', target).status).toBe('updated');

        // Bytes before the name, name before its directory entry.
        expect(events.indexOf('write')).toBeLessThan(events.indexOf('fsync:temp'));
        expect(events[events.indexOf('rename') - 1]).toBe('fsync:temp');
        expect(events.slice(events.indexOf('rename') + 1)).toContain('fsync:directory');
        expect(events).not.toContain('open:wrong-directory');
      } finally {
        vi.doUnmock('node:fs');
        vi.resetModules();
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'still installs when the filesystem refuses a directory sync',
    async () => {
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-dirsync-fail-'));
      try {
        const target = path.join(tempDir, 'mcp.json');
        writeFileSync(target, '{"mcpServers":{}}\n', 'utf8');

        vi.resetModules();
        vi.doMock('node:fs', async () => {
          const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
          return {
            ...actual,
            // A directory handler that cannot sync is a durability
            // limitation, not a reason to fail a write that succeeded.
            fsyncSync: (fd: number): void => {
              const isDirectory = actual.fstatSync(fd).isDirectory();
              if (isDirectory) {
                const error = new Error('EINVAL: invalid argument, fsync') as NodeJS.ErrnoException;
                error.code = 'EINVAL';
                throw error;
              }
              actual.fsyncSync(fd);
            },
          };
        });
        const mocked = await import('../src/commands/mcp-install.js');

        expect(mocked.installClientConfig('cursor', target).status).toBe('updated');
        expect(readFileSync(target, 'utf8')).toContain('"mcpServers"');
        expect(readdirSync(tempDir)).toEqual(['mcp.json']);
      } finally {
        vi.doUnmock('node:fs');
        vi.resetModules();
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'removes the temp file when the write fails part-way through',
    async () => {
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-partial-'));
      try {
        const target = path.join(tempDir, 'mcp.json');
        const original = '{"mcpServers":{}}\n';
        writeFileSync(target, original, 'utf8');

        // A disk that fills between the temp file's creation and its content
        // is the case the cleanup exists for, and it cannot be reproduced
        // portably (a real ENOSPC needs a disposable filesystem), so the one
        // fs call that fails is substituted. Only `writeFileSync` is replaced
        // and only for a file descriptor, which is the temp write.
        vi.resetModules();
        vi.doMock('node:fs', async () => {
          const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
          return {
            ...actual,
            writeFileSync: (
              file: Parameters<typeof actual.writeFileSync>[0],
              data: Parameters<typeof actual.writeFileSync>[1],
              options?: Parameters<typeof actual.writeFileSync>[2],
            ): void => {
              if (typeof file === 'number') {
                const error = new Error(
                  'ENOSPC: no space left on device, write',
                ) as NodeJS.ErrnoException;
                error.code = 'ENOSPC';
                throw error;
              }
              actual.writeFileSync(file, data, options);
            },
          };
        });
        const partial = await import('../src/commands/mcp-install.js');

        expect(() => partial.installClientConfig('cursor', target)).toThrow(/ENOSPC/);
        // The config is untouched AND the half-made temp is gone: a leftover
        // would make a later run with the same pid fail with EEXIST.
        expect(readFileSync(target, 'utf8')).toBe(original);
        expect(readdirSync(tempDir)).toEqual(['mcp.json']);
      } finally {
        vi.doUnmock('node:fs');
        vi.resetModules();
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  it('refuses to clobber a config it cannot parse', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-invalid-'));
    try {
      const target = path.join(tempDir, 'mcp.json');
      // JSONC: VS Code and Cursor both accept comments and trailing commas in
      // their config files, and `JSON.parse` rejects them. The previous
      // behaviour replaced the whole file with `{"mcpServers": …}`.
      const original = '{\n  // my servers\n  "mcpServers": { "other": { "command": "x" } },\n}\n';
      writeFileSync(target, original, 'utf8');

      expect(() => installClientConfig('cursor', target)).toThrow(CommandError);
      try {
        installClientConfig('cursor', target);
      } catch (error) {
        expect((error as CommandError).exitCode).toBe(EXIT.REFUSED);
      }
      expect(readFileSync(target, 'utf8')).toBe(original);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('refuses to clobber a config whose root is not a JSON object', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-array-'));
    try {
      const target = path.join(tempDir, 'mcp.json');
      writeFileSync(target, '[]\n', 'utf8');
      expect(() => installClientConfig('cursor', target)).toThrow(CommandError);
      expect(readFileSync(target, 'utf8')).toBe('[]\n');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects a client name it does not know', () => {
    expect(() => runMcpInstallCommand({ client: 'emacs' })).toThrow(CommandError);
    let caught: unknown;
    try {
      runMcpInstallCommand({ client: 'cursor,emacs' });
    } catch (error) {
      caught = error;
    }
    // Outside the `catch`: an assertion inside it silently passes when
    // nothing is thrown at all, which is exactly the regression this covers.
    expect(caught).toBeInstanceOf(CommandError);
    expect((caught as CommandError).exitCode).toBe(EXIT.USAGE);
  });

  it('refuses a config that is not valid UTF-8 instead of rewriting its bytes', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-utf8-'));
    try {
      const target = path.join(tempDir, 'mcp.json');
      // Windows-1252 "café" in a JSON string: `e9` is not valid UTF-8, but a
      // lenient decode turns it into U+FFFD and the file still parses.
      const original = Buffer.concat([
        Buffer.from('{"note":"caf'),
        Buffer.from([0xe9]),
        Buffer.from('","mcpServers":{}}'),
      ]);
      writeFileSync(target, original);

      let caught: unknown;
      try {
        installClientConfig('cursor', target);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(CommandError);
      expect((caught as CommandError).exitCode).toBe(EXIT.REFUSED);
      expect(readFileSync(target).equals(original)).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('refuses a config whose mcpServers is not an object', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-servers-'));
    try {
      const target = path.join(tempDir, 'mcp.json');
      for (const original of ['{"mcpServers":[]}\n', '{"mcpServers":"cursor"}\n']) {
        writeFileSync(target, original, 'utf8');
        expect(() => installClientConfig('cursor', target)).toThrow(CommandError);
        expect(readFileSync(target, 'utf8')).toBe(original);
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('keeps the mode of a config it updates', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-mode-'));
    // A umask of 002 would leave 0664 on a newly created file by itself, so
    // the test would pass with the chmod removed. Pin the umask that makes
    // the bits disappear, and restore whatever the runner had.
    const previousUmask = process.umask(0o022);
    try {
      const target = path.join(tempDir, 'mcp.json');
      writeFileSync(target, '{"mcpServers":{}}\n', 'utf8');
      chmodSync(target, 0o664);
      installClientConfig('cursor', target);
      expect(statSync(target).mode & 0o777).toBe(0o664);
    } finally {
      process.umask(previousUmask);
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')(
    'writes through a symlinked config instead of replacing the link',
    () => {
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-link-'));
      try {
        // Dotfile setups keep the real config in a tracked directory and
        // symlink the client's path at it; a rename onto the LINK would leave
        // the tracked file untouched and the user's setup broken.
        const real = path.join(tempDir, 'real.json');
        writeFileSync(real, '{"mcpServers":{"other":{"command":"x"}}}\n', 'utf8');
        const link = path.join(tempDir, 'mcp.json');
        symlinkSync(real, link);

        installClientConfig('cursor', link);

        expect(lstatSync(link).isSymbolicLink()).toBe(true);
        const content = JSON.parse(readFileSync(real, 'utf8')) as Record<string, unknown>;
        const servers = content['mcpServers'] as Record<string, unknown>;
        expect(servers['other']).toEqual({ command: 'x' });
        expect(servers['cfr-free']).toBeDefined();
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'creates the target of a dangling symlink instead of replacing the link',
    () => {
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-dangling-'));
      try {
        // A dotfiles setup links the client's path at a tracked file it has
        // not created yet. Resolving the link must not fall back to the
        // link's own path: a rename there would replace it with a regular
        // file and detach the setup.
        const real = path.join(tempDir, 'tracked.json');
        const link = path.join(tempDir, 'mcp.json');
        symlinkSync(real, link);

        expect(installClientConfig('cursor', link).status).toBe('created');

        expect(lstatSync(link).isSymbolicLink()).toBe(true);
        const content = JSON.parse(readFileSync(real, 'utf8')) as Record<string, unknown>;
        expect(content['mcpServers']).toBeDefined();
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'resolves a relative link against the directory it really sits in',
    () => {
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-dirlink-'));
      try {
        // The client's directory is a symlink two levels down (a dotfiles
        // setup). The config inside it points one level up, so it names the
        // file beside the TRACKED directory — not the file beside the link.
        const deep = path.join(tempDir, 'deep');
        const tracked = path.join(deep, 'tracked');
        mkdirSync(tracked, { recursive: true });
        const intended = path.join(deep, 'shared.json');
        writeFileSync(intended, '{"mcpServers":{}}\n', 'utf8');
        const clientDir = path.join(tempDir, 'client');
        symlinkSync(tracked, clientDir);
        const config = path.join(clientDir, 'mcp.json');
        symlinkSync('../shared.json', config);

        expect(installClientConfig('cursor', config).status).toBe('updated');

        expect(lstatSync(config).isSymbolicLink()).toBe(true);
        const content = JSON.parse(readFileSync(intended, 'utf8')) as Record<string, unknown>;
        expect(content['mcpServers']).toBeDefined();
        // A lexical `..` would have created this file instead, replacing
        // content the config never read.
        expect(existsSync(path.join(tempDir, 'shared.json'))).toBe(false);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'resolves a link whose own text walks out of a symlinked directory',
    () => {
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-inlink-'));
      try {
        // The link's OWN text walks out of a symlinked directory. The kernel
        // pops the RESOLVED directory there; a lexical rewrite pops the
        // NAME, and the two name different files. The installer must write
        // the file the READ reaches.
        const tracked = path.join(tempDir, 'other', 'deep');
        mkdirSync(tracked, { recursive: true });
        const intended = path.join(tempDir, 'other', 'real.json');
        writeFileSync(intended, '{"mcpServers":{"other":{"command":"x"}}}\n', 'utf8');
        // A bystander at the position a lexical rewrite would name.
        const bystander = path.join(tempDir, 'real.json');
        writeFileSync(bystander, '{"mcpServers":{"untouched":true}}\n', 'utf8');
        symlinkSync(tracked, path.join(tempDir, 'sub'));
        const config = path.join(tempDir, 'mcp.json');
        symlinkSync('sub/../real.json', config);

        expect(installClientConfig('cursor', config).status).toBe('updated');

        expect(lstatSync(config).isSymbolicLink()).toBe(true);
        // The file the kernel reads is the one that was updated...
        const content = JSON.parse(readFileSync(intended, 'utf8')) as Record<string, unknown>;
        const servers = content['mcpServers'] as Record<string, unknown>;
        expect(servers['other']).toEqual({ command: 'x' });
        expect(servers['cfr-free']).toBeDefined();
        // ...and the bystander a lexical rewrite would have clobbered is
        // untouched.
        const untouched = JSON.parse(readFileSync(bystander, 'utf8')) as Record<string, unknown>;
        expect(untouched['mcpServers']).toEqual({ untouched: true });
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'refuses a link the OS cannot reach instead of writing over a bystander',
    () => {
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-unreach-'));
      try {
        // The link's text walks out of a directory that is not there, so the
        // OS cannot reach the config at all — it cannot create it either.
        // A lexical rewrite of the text would name a different file, and
        // writing there would clobber something the config never named.
        const bystander = path.join(tempDir, 'real.json');
        writeFileSync(bystander, '{"mcpServers":{"untouched":true}}\n', 'utf8');
        const config = path.join(tempDir, 'mcp.json');
        symlinkSync('sub/../real.json', config);

        expect(() => installClientConfig('cursor', config)).toThrow();
        // The bystander is untouched.
        const untouched = JSON.parse(readFileSync(bystander, 'utf8')) as Record<string, unknown>;
        expect(untouched['mcpServers']).toEqual({ untouched: true });
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  // As root, `access(…, W_OK)` succeeds on a 0444 file, so there is nothing
  // for this check to refuse.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'refuses a read-only config instead of replacing it through the rename',
    () => {
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-readonly-'));
      try {
        const target = path.join(tempDir, 'mcp.json');
        const original = '{"mcpServers":{"other":{"command":"x"}}}\n';
        writeFileSync(target, original, 'utf8');
        // The rename needs write permission on the DIRECTORY only, so without
        // an explicit check this read-only file would be replaced silently.
        chmodSync(target, 0o444);

        let caught: unknown;
        try {
          installClientConfig('cursor', target);
        } catch (error) {
          caught = error;
        }
        // The refusal is this module's, not the filesystem's: an OS error
        // would carry an errno code. Asserting on that rather than on the
        // message keeps a revert detectable without pinning the wording.
        expect(caught).toBeInstanceOf(Error);
        expect((caught as NodeJS.ErrnoException).code).toBeUndefined();
        // A plain Error is exit 1; `CommandError` carries `exitCode` and would
        // turn this into exit 5, which README reserves for an unparseable
        // config. Neither the class nor the field may appear.
        expect(caught).not.toBeInstanceOf(CommandError);
        expect((caught as { exitCode?: number }).exitCode).toBeUndefined();
        chmodSync(target, 0o644);
        expect(readFileSync(target, 'utf8')).toBe(original);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'keeps the original config when the rename fails',
    async () => {
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-rename-fail-'));
      try {
        const target = path.join(tempDir, 'mcp.json');
        const original = '{"mcpServers":{"existing":{"command":"x"}}}\n';
        writeFileSync(target, original, 'utf8');

        // The rename is the one step that publishes the new file, so a
        // version that cleared the destination first would lose the config
        // here — which is the data loss this function exists to prevent.
        vi.resetModules();
        vi.doMock('node:fs', async () => {
          const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
          return {
            ...actual,
            renameSync: (): void => {
              const error = new Error(
                'ENOSPC: no space left on device, rename',
              ) as NodeJS.ErrnoException;
              error.code = 'ENOSPC';
              throw error;
            },
          };
        });
        const mocked = await import('../src/commands/mcp-install.js');

        expect(() => mocked.installClientConfig('cursor', target)).toThrow(/ENOSPC/);
        expect(readFileSync(target, 'utf8')).toBe(original);
        expect(readdirSync(tempDir)).toEqual(['mcp.json']);
      } finally {
        vi.doUnmock('node:fs');
        vi.resetModules();
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'refuses a pre-created temp path instead of writing through it',
    () => {
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-symlink-'));
      try {
        const target = path.join(tempDir, 'mcp.json');
        const victim = path.join(tempDir, 'victim.txt');
        writeFileSync(victim, 'untouched\n', 'utf8');
        // The temp name is predictable; a hostile or accidental file sitting
        // there must fail the install, not receive the config.
        const squatter = `${target}.${process.pid}.cfr-free.tmp`;
        symlinkSync(victim, squatter);
        expect(() => installClientConfig('cursor', target)).toThrow();
        expect(readFileSync(victim, 'utf8')).toBe('untouched\n');
        expect(existsSync(target)).toBe(false);
        // The cleanup removes only a temp this call CREATED. An occupant that
        // was already there — this link — has to survive the refusal too, or
        // the error path would delete a file it never made.
        expect(lstatSync(squatter).isSymbolicLink()).toBe(true);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  it('supports --print mode without writing files', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-print-'));
    try {
      const res = runMcpInstallCommand({ print: true, cwd: tempDir, homedir: tempDir });
      expect(res.output).toContain('```json');
      expect(res.output).toContain('"cfr-free"');
      expect(res.results.every((r) => r.status === 'printed')).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('prints the shape each selected client reads', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-print-'));
    /** The JSON blocks of a printed output, parsed, in order. */
    const blocks = (client: string): unknown[] =>
      [
        ...runMcpInstallCommand({
          print: true,
          client,
          cwd: tempDir,
          homedir: tempDir,
        }).output.matchAll(/```json\n([\s\S]*?)\n```/g),
      ].map((match) => JSON.parse(match[1] ?? ''));
    const entry = { command: 'npx', args: ['-y', 'cfr-free@latest', 'mcp'] };
    const shared = { mcpServers: { 'cfr-free': entry } };
    const vscode = { servers: { 'cfr-free': { type: 'stdio', ...entry } } };
    try {
      // VS Code alone: its own shape, and not the one it does not read.
      expect(blocks('vscode')).toEqual([vscode]);
      // The other clients keep exactly the block they always printed.
      expect(blocks('cursor')).toEqual([shared]);
      expect(blocks('claude,windsurf')).toEqual([shared]);
      expect(blocks('all')).toEqual([shared, vscode]);
      const labelled = runMcpInstallCommand({ print: true, cwd: tempDir, homedir: tempDir }).output;
      expect(labelled).toContain('For VS Code (.vscode/mcp.json):');
      expect(existsSync(path.join(tempDir, '.vscode'))).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('installs across clients in specified cwd and homedir', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-run-'));
    try {
      const res = runMcpInstallCommand({
        client: 'cursor,vscode',
        cwd: tempDir,
        homedir: tempDir,
      });
      expect(res.results.length).toBe(2);
      expect(res.output).toContain('Configured cfr-free for cursor');
      expect(res.output).toContain('Configured cfr-free for vscode');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // VS Code's editor-managed `.vscode/mcp.json` does not read the
  // `mcpServers` shape the other clients do: it takes a top-level `servers`
  // with a `type` on each entry. These are FIXTURE checks — they assert the
  // bytes the installer writes; no editor is launched to load them.

  it('creates .vscode/mcp.json with top-level servers and type stdio', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-vscode-'));
    try {
      const target = path.join(tempDir, '.vscode', 'mcp.json');
      const result = installClientConfig('vscode', target);
      expect(result.status).toBe('created');

      const content = JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>;
      // Exactly one top-level key: `servers`, and no `mcpServers`.
      expect(Object.keys(content)).toEqual(['servers']);
      expect(content['mcpServers']).toBeUndefined();
      const servers = content['servers'] as Record<string, unknown>;
      const entry = servers['cfr-free'] as Record<string, unknown>;
      expect(entry['type']).toBe('stdio');
      expect(entry).toEqual({
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'cfr-free@latest', 'mcp'],
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('merges into an existing .vscode/mcp.json and keeps its other keys', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-vscode-merge-'));
    try {
      const target = path.join(tempDir, '.vscode', 'mcp.json');
      mkdirSync(path.dirname(target), { recursive: true });
      const inputs = [{ type: 'promptString', id: 'who' }];
      const original = {
        inputs,
        servers: { foreign: { type: 'http', url: 'https://example.invalid/mcp' } },
        mcpServers: { stale: { command: 'stale-cmd' } },
      };
      writeFileSync(target, JSON.stringify(original, null, 2) + '\n', 'utf8');

      expect(installClientConfig('vscode', target).status).toBe('updated');

      const content = JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>;
      const servers = content['servers'] as Record<string, unknown>;
      expect(servers['foreign']).toEqual({ type: 'http', url: 'https://example.invalid/mcp' });
      expect(servers['cfr-free']).toEqual({
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'cfr-free@latest', 'mcp'],
      });
      // The stale block under the OTHER key is neither merged into nor
      // dropped: only the key this client reads is written.
      expect(content['mcpServers']).toEqual({ stale: { command: 'stale-cmd' } });
      expect(content['inputs']).toEqual(inputs);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps the type-less mcpServers shape for cursor, claude and windsurf', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-others-'));
    try {
      for (const client of ['cursor', 'claude', 'windsurf'] as const) {
        const target = path.join(tempDir, `${client}.json`);
        expect(installClientConfig(client, target).status).toBe('created');

        const content = JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>;
        expect(Object.keys(content)).toEqual(['mcpServers']);
        expect(content['servers']).toBeUndefined();
        const servers = content['mcpServers'] as Record<string, unknown>;
        const entry = servers['cfr-free'] as Record<string, unknown>;
        expect(entry).toEqual({ command: 'npx', args: ['-y', 'cfr-free@latest', 'mcp'] });
        expect(entry).not.toHaveProperty('type');
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('refuses a .vscode/mcp.json whose servers is not an object', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cfr-mcp-vscode-bad-'));
    try {
      const target = path.join(tempDir, '.vscode', 'mcp.json');
      mkdirSync(path.dirname(target), { recursive: true });
      for (const original of ['{"servers":[]}\n', '{"servers":null}\n', '{"servers":"vscode"}\n']) {
        writeFileSync(target, original, 'utf8');

        let caught: unknown;
        try {
          installClientConfig('vscode', target);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(CommandError);
        expect((caught as CommandError).exitCode).toBe(EXIT.REFUSED);
        // The message names the offending key, so the reader knows which
        // block in which file to fix.
        expect((caught as CommandError).message).toContain('"servers"');
        expect(readFileSync(target, 'utf8')).toBe(original);
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
