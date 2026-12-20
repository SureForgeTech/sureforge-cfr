import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import net from 'node:net';
import { loadConfig } from '../src/config.js';
import { ensureIndex } from '../src/commands/ensure-index.js';
import { runSearchCommand } from '../src/commands/search.js';
import { runServeCommand } from '../src/commands/serve.js';
import { corpusHash } from '../src/core/changes.js';
import { SCHEMA_VERSION, Store } from '../src/core/store.js';
import { createTestLogger, makeSection } from './helpers.js';

/**
 * Install/upgrade startup (issue #383): a supported older index must open
 * through the serving startup paths without a manual repair sync, keeping
 * its rows readable; an interrupted or locked upgrade attempt must leave
 * the pre-upgrade file intact and recoverable.
 */

/** A faithful v2 file: v3-seeded rows/edges downgraded to the v2 shape. */
function makeV2File(): { file: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-free-v2-startup-'));
  const file = path.join(dir, 'index.sqlite');
  const seed = Store.open(file);
  seed.replaceAll(
    [
      makeSection({
        citation: '4.125',
        heading: 'Diagnosis of mental disorders.',
        text: 'Diagnosis target body.',
      }),
      makeSection({
        citation: '4.130',
        heading: 'Evaluation of residual functional capacity.',
        text: 'See § 4.125 for details.',
      }),
    ],
    '2026-01-01',
    {
      issue_date: '2026-01-01',
      synced_at: new Date().toISOString(),
      appendices_count: '0',
      structure_json: '{}',
      parser_version: '1',
    },
  );
  const receipt = corpusHash(seed.snapshotTextHashes(38));
  seed.setMeta('title.38.corpus_hash', receipt);
  seed.setMeta('corpus_hash', receipt);
  seed.close();
  const raw = new DatabaseSync(file);
  raw.exec(`
    CREATE TEMP TABLE sections_backup AS SELECT * FROM sections;
    CREATE TEMP TABLE edges_backup AS SELECT citing_id, cited_citation FROM section_references;
    DROP TABLE section_references;
    DROP TABLE sections;
    CREATE TABLE sections (
      id INTEGER PRIMARY KEY,
      citation TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('section', 'appendix')),
      heading TEXT NOT NULL,
      chapter TEXT, subchapter TEXT, part TEXT, subpart TEXT,
      subject_group TEXT,
      path TEXT NOT NULL,
      text TEXT NOT NULL,
      markdown TEXT NOT NULL,
      issue_date TEXT NOT NULL,
      UNIQUE (citation)
    );
    INSERT INTO sections
      SELECT id, citation, kind, heading, chapter, subchapter, part, subpart,
             subject_group, path, text, markdown, issue_date
      FROM sections_backup;
    CREATE TABLE section_references (
      citing_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
      cited_citation TEXT NOT NULL,
      PRIMARY KEY (citing_id, cited_citation)
    ) WITHOUT ROWID;
    INSERT INTO section_references SELECT * FROM edges_backup;
    PRAGMA user_version = 2;
  `);
  raw.close();
  return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function makeV1File(): { file: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-free-v1-startup-'));
  const file = path.join(dir, 'index.sqlite');
  const seed = Store.open(file);
  seed.replaceAll(
    [
      makeSection({
        citation: '4.125',
        heading: 'Diagnosis of mental disorders.',
        text: 'Diagnosis target body.',
      }),
      makeSection({
        citation: '4.130',
        heading: 'Evaluation of residual functional capacity.',
        text: 'See § 4.125 for details.',
      }),
    ],
    '2026-01-01',
    {
      issue_date: '2026-01-01',
      synced_at: new Date().toISOString(),
      appendices_count: '0',
      structure_json: '{}',
      parser_version: '1',
    },
  );
  seed.close();
  const raw = new DatabaseSync(file);
  raw.exec(`
    CREATE TEMP TABLE sections_backup AS SELECT * FROM sections;
    CREATE TEMP TABLE edges_backup AS SELECT citing_id, cited_citation FROM section_references;
    DROP TABLE section_references;
    DROP TABLE sections;
    CREATE TABLE sections (
      id INTEGER PRIMARY KEY,
      citation TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('section', 'appendix')),
      heading TEXT NOT NULL,
      chapter TEXT, subchapter TEXT, part TEXT, subpart TEXT,
      subject_group TEXT,
      path TEXT NOT NULL,
      text TEXT NOT NULL,
      markdown TEXT NOT NULL,
      issue_date TEXT NOT NULL,
      UNIQUE (citation)
    );
    INSERT INTO sections
      SELECT id, citation, kind, heading, chapter, subchapter, part, subpart,
             subject_group, path, text, markdown, issue_date
      FROM sections_backup;
    PRAGMA user_version = 1;
  `);
  raw.close();
  return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function rawVersion(file: string): number {
  const raw = new DatabaseSync(file);
  try {
    const row = raw.prepare('PRAGMA user_version').get() as Record<string, unknown>;
    return Number(row['user_version']);
  } finally {
    raw.close();
  }
}

/**
 * Fixture-only connection with SQLite defensive mode off. Node >= 24
 * enables defensive mode by default, which forbids writable_schema
 * edits and shadow-table writes — exactly the operations needed to
 * manufacture a missing-docsize-shadow fixture. Production connections
 * never pass this option. (The option is silently ignored on Node 22,
 * whose types also lack it, hence the cast.)
 */
function openFixtureDb(file: string): DatabaseSync {
  const Ctor = DatabaseSync as unknown as new (
    path: string,
    options?: { defensive?: boolean },
  ) => DatabaseSync;
  return new Ctor(file, { defensive: false });
}

describe('upgrade startup (issue #383)', () => {
  it('strict opens still refuse a schema-2 file, startup opens adopt it preserving rows and edges', () => {
    const v2 = makeV2File();
    try {
      expect(() => Store.open(v2.file)).toThrow(/schema version 2 is not supported/);
      const store = Store.open(v2.file, { allowSchemaUpgrade: true });
      try {
        expect(store.countSections()).toBe(2);
        expect(store.citedBy('4.125')).toEqual(['4.130']);
        expect(store.getSection('4.125', 'section')?.text).toContain('Diagnosis target body');
      } finally {
        store.close();
      }
      expect(rawVersion(v2.file)).toBe(SCHEMA_VERSION);
      // A second launch opens the adopted file plainly and idempotently.
      const reopened = Store.open(v2.file);
      try {
        expect(reopened.countSections()).toBe(2);
      } finally {
        reopened.close();
      }
    } finally {
      v2.cleanup();
    }
  });

  it('a failed adoption rolls back to the intact schema-2 file and a retry recovers', () => {
    const v2 = makeV2File();
    try {
      // Sabotage the edge backfill (after the sections table swap) with an
      // abort trigger on section_references inserts.
      const raw = new DatabaseSync(v2.file);
      raw.exec(`
        CREATE TRIGGER sabotage_fts_repair
        BEFORE INSERT ON section_references
        BEGIN SELECT RAISE(ABORT, 'sabotage'); END;
      `);
      raw.close();
      expect(() => Store.open(v2.file, { allowSchemaUpgrade: true })).toThrow();
      // Rollback: still schema 2, still the old sections shape, rows intact.
      expect(rawVersion(v2.file)).toBe(2);
      const check = new DatabaseSync(v2.file);
      try {
        const columns = check
          .prepare("SELECT name FROM pragma_table_info('sections')")
          .all()
          .map((row) => String((row as Record<string, unknown>)['name']));
        expect(columns).not.toContain('title');
        expect(check.prepare('SELECT count(*) AS n FROM sections').get()).toMatchObject({ n: 2 });
      } finally {
        check.close();
      }
      // Remove the sabotage; the next startup open adopts cleanly.
      const repair = new DatabaseSync(v2.file);
      repair.exec('DROP TRIGGER sabotage_fts_repair;');
      repair.close();
      const store = Store.open(v2.file, { allowSchemaUpgrade: true });
      try {
        expect(store.countSections()).toBe(2);
        expect(
          store.search({ query: 'diagnosis', page: 1, perPage: 10 }).hits.map((h) => h.citation),
        ).toContain('4.125');
      } finally {
        store.close();
      }
      expect(rawVersion(v2.file)).toBe(SCHEMA_VERSION);
    } finally {
      v2.cleanup();
    }
  });

  it('a locked concurrent launch preserves the schema-2 file and a retry succeeds', () => {
    const v2 = makeV2File();
    try {
      const holder = new DatabaseSync(v2.file);
      holder.exec('BEGIN EXCLUSIVE');
      try {
        expect(() => Store.open(v2.file, { allowSchemaUpgrade: true, busyTimeoutMs: 50 })).toThrow(
          /locked|busy/i,
        );
      } finally {
        holder.exec('ROLLBACK');
        holder.close();
      }
      expect(rawVersion(v2.file)).toBe(2);
      const store = Store.open(v2.file, { allowSchemaUpgrade: true });
      try {
        expect(store.countSections()).toBe(2);
      } finally {
        store.close();
      }
    } finally {
      v2.cleanup();
    }
  });

  it('offline startup on the adopted index needs no eCFR client', async () => {
    const v2 = makeV2File();
    try {
      const store = Store.open(v2.file, { allowSchemaUpgrade: true });
      try {
        const config = loadConfig({
          CFR_INDEX_PATH: v2.file,
          CFR_TITLES: '38',
          CFR_AUTO_SYNC: '0',
        });
        let built = 0;
        const freshness = await ensureIndex(store, config, createTestLogger(), {
          createEcfr: () => {
            built += 1;
            throw new Error('unexpected network client during offline boot');
          },
        });
        expect(freshness).toBe('fresh');
        expect(built).toBe(0);
      } finally {
        store.close();
      }
    } finally {
      v2.cleanup();
    }
  });

  it('the search startup path serves a schema-2 index with no manual sync', async () => {
    const v2 = makeV2File();
    try {
      const config = loadConfig({
        CFR_INDEX_PATH: v2.file,
        CFR_TITLES: '38',
        CFR_AUTO_SYNC: '0',
      });
      const result = await runSearchCommand(config, createTestLogger(), 'diagnosis');
      expect(result.hits.map((h) => h.citation)).toContain('4.125');
      expect(rawVersion(v2.file)).toBe(SCHEMA_VERSION);
    } finally {
      v2.cleanup();
    }
  });

  it('the serve startup path serves a schema-2 index with no manual sync', async () => {
    const v2 = makeV2File();
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const address = probe.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const controller = new AbortController();
    let served: string | null = null;
    try {
      const config = loadConfig({
        CFR_INDEX_PATH: v2.file,
        CFR_PORT: String(port),
        CFR_TITLES: '38',
        CFR_AUTO_SYNC: '0',
      });
      const running = runServeCommand(config, createTestLogger(), {
        onListening: (url) => {
          served = url;
        },
        stop: controller.signal,
      });
      for (let attempt = 0; attempt < 100 && served === null; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(served).not.toBeNull();
      controller.abort();
      expect(await running).toBe(0);
      expect(rawVersion(v2.file)).toBe(SCHEMA_VERSION);
    } finally {
      v2.cleanup();
    }
  });

  it('an empty data directory creates a usable current-schema index', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-free-empty-'));
    const file = path.join(dir, 'nested', 'index.sqlite');
    try {
      const store = Store.open(file, { allowSchemaUpgrade: true });
      try {
        expect(store.countSections()).toBe(0);
      } finally {
        store.close();
      }
      expect(rawVersion(file)).toBe(SCHEMA_VERSION);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('startup adoption of a schema-1 file backfills reverse-reference edges', () => {
    const v1 = makeV1File();
    try {
      const store = Store.open(v1.file, { allowSchemaUpgrade: true });
      try {
        expect(store.countSections()).toBe(2);
        // § 4.130 cites § 4.125 in its text: the rebuilt edge table must
        // answer citedBy, not serve a silently empty list forever.
        expect(store.citedBy('4.125')).toEqual(['4.130']);
      } finally {
        store.close();
      }
      expect(rawVersion(v1.file)).toBe(SCHEMA_VERSION);
    } finally {
      v1.cleanup();
    }
  });

  it('repairs a legacy interrupted adoption that left an empty edge table', () => {
    const v1 = makeV1File();
    try {
      // The pre-fix interrupted state: SCHEMA_SQL had already created the
      // empty v3-shaped edge table, then the process died before adopting.
      const raw = new DatabaseSync(v1.file);
      raw.exec(`
        CREATE TABLE section_references (
          citing_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
          citing_title INTEGER NOT NULL DEFAULT 38,
          cited_citation TEXT NOT NULL,
          PRIMARY KEY (citing_id, cited_citation)
        ) WITHOUT ROWID;
      `);
      raw.close();
      const store = Store.open(v1.file, { allowSchemaUpgrade: true });
      try {
        expect(store.citedBy('4.125')).toEqual(['4.130']);
      } finally {
        store.close();
      }
    } finally {
      v1.cleanup();
    }
  });

  it('a refused strict open leaves a schema-1 file byte-identical and unmigrated', () => {
    const v1 = makeV1File();
    try {
      const before = createHash('sha256').update(readFileSync(v1.file)).digest('hex');
      expect(() => Store.open(v1.file)).toThrow(/schema version 1 is not supported/);
      const after = createHash('sha256').update(readFileSync(v1.file)).digest('hex');
      expect(after).toBe(before);
      const raw = new DatabaseSync(v1.file);
      try {
        const tables = raw
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all()
          .map((row) => String((row as Record<string, unknown>)['name']));
        expect(tables).not.toContain('section_references');
      } finally {
        raw.close();
      }
    } finally {
      v1.cleanup();
    }
  });

  it('a failed schema-1 adoption rolls back schema objects as well as data, then a retry recovers', () => {
    const v1 = makeV1File();
    try {
      // Sabotage the sections table swap with a view squatting on the
      // migration's temp table name, so CREATE TABLE sections_v3 fails.
      const raw = new DatabaseSync(v1.file);
      raw.exec('CREATE VIEW sections_v3 AS SELECT 1 AS x;');
      raw.close();
      expect(() => Store.open(v1.file, { allowSchemaUpgrade: true })).toThrow();
      expect(rawVersion(v1.file)).toBe(1);
      const check = new DatabaseSync(v1.file);
      try {
        const tables = check
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all()
          .map((row) => String((row as Record<string, unknown>)['name']));
        expect(tables).not.toContain('section_references');
        expect(check.prepare('SELECT count(*) AS n FROM sections').get()).toMatchObject({ n: 2 });
      } finally {
        check.close();
      }
      const repair = new DatabaseSync(v1.file);
      repair.exec('DROP VIEW sections_v3;');
      repair.close();
      const store = Store.open(v1.file, { allowSchemaUpgrade: true });
      try {
        expect(store.citedBy('4.125')).toEqual(['4.130']);
      } finally {
        store.close();
      }
    } finally {
      v1.cleanup();
    }
  });
});

describe('edge repair after adoption (retrospective round 2)', () => {
  it('repairs a v3-stamped file whose edge table is empty, on startup open only', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-free-v3-empty-edges-'));
    const file = path.join(dir, 'index.sqlite');
    try {
      const seed = Store.open(file);
      seed.replaceAll(
        [
          makeSection({ citation: '4.125', heading: 'Diagnosis.', text: 'Diagnosis target body.' }),
          makeSection({
            citation: '4.130',
            heading: 'Evaluation.',
            text: 'See § 4.125 for details.',
          }),
        ],
        '2026-01-01',
        { issue_date: '2026-01-01', synced_at: new Date().toISOString() },
      );
      seed.close();
      // Simulate the pre-fix adoption outcome: stamped v3, rows present,
      // edge table silently empty.
      const raw = new DatabaseSync(file);
      raw.exec('DELETE FROM section_references;');
      raw.close();

      const strict = Store.open(file);
      try {
        expect(strict.citedBy('4.125')).toEqual([]);
      } finally {
        strict.close();
      }
      const startup = Store.open(file, { allowSchemaUpgrade: true });
      try {
        expect(startup.citedBy('4.125')).toEqual(['4.130']);
      } finally {
        startup.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('adoption rebuilds edges deterministically, dropping wrong pre-existing rows', () => {
    const v1 = makeV1File();
    try {
      const raw = new DatabaseSync(v1.file);
      raw.exec(`
        CREATE TABLE section_references (
          citing_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
          citing_title INTEGER NOT NULL DEFAULT 38,
          cited_citation TEXT NOT NULL,
          PRIMARY KEY (citing_id, cited_citation)
        ) WITHOUT ROWID;
        INSERT INTO section_references SELECT id, 38, '9.999' FROM sections WHERE citation = '4.130';
      `);
      raw.close();
      const store = Store.open(v1.file, { allowSchemaUpgrade: true });
      try {
        expect(store.citedBy('4.125')).toEqual(['4.130']);
        expect(store.citedBy('9.999')).toEqual([]);
      } finally {
        store.close();
      }
    } finally {
      v1.cleanup();
    }
  });

  it('adoption stamps hybrid edges with the citing row title, not a blanket 38', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-free-hybrid-'));
    const file = path.join(dir, 'index.sqlite');
    try {
      const seed = Store.open(file);
      seed.replaceAll(
        [
          makeSection({
            title: 32,
            citation: '4.125',
            heading: 'Diagnosis.',
            text: 'Diagnosis target body.',
          }),
          makeSection({
            title: 32,
            citation: '4.130',
            heading: 'Evaluation.',
            text: 'See § 4.125 for details.',
          }),
        ],
        '2026-01-01',
        { issue_date: '2026-01-01', synced_at: new Date().toISOString() },
      );
      seed.close();
      // Downgrade only the edge table to the v2 shape (no citing_title),
      // stamp 2: sections keep their real titles, edges lose theirs.
      const raw = new DatabaseSync(file);
      raw.exec(`
        CREATE TEMP TABLE edges_backup AS
          SELECT citing_id, cited_citation FROM section_references;
        DROP TABLE section_references;
        CREATE TABLE section_references (
          citing_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
          cited_citation TEXT NOT NULL,
          PRIMARY KEY (citing_id, cited_citation)
        ) WITHOUT ROWID;
        INSERT INTO section_references SELECT * FROM edges_backup;
        PRAGMA user_version = 2;
      `);
      raw.close();
      const store = Store.open(file, { allowSchemaUpgrade: true });
      try {
        expect(store.citedBy('4.125', 32)).toEqual(['4.130']);
        expect(store.citedBy('4.125', 38)).toEqual([]);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('current-version repair completeness (issue #394)', () => {
  function seedTwoSections(title: number): { file: string; cleanup: () => void } {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-free-repair394-'));
    const file = path.join(dir, 'index.sqlite');
    const seed = Store.open(file);
    seed.replaceAll(
      [
        makeSection({
          title,
          citation: '4.125',
          heading: 'Diagnosis.',
          text: 'Diagnosis target body.',
        }),
        makeSection({
          title,
          citation: '4.130',
          heading: 'Evaluation.',
          text: 'See § 4.125 for details.',
        }),
      ],
      '2026-01-01',
      { issue_date: '2026-01-01', synced_at: new Date().toISOString() },
    );
    seed.close();
    return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  it('repairs blanket-38 edge titles on startup open, never on strict open', () => {
    const seeded = seedTwoSections(32);
    try {
      const raw = new DatabaseSync(seeded.file);
      raw.exec('UPDATE section_references SET citing_title = 38;');
      raw.close();
      const strict = Store.open(seeded.file);
      try {
        expect(strict.citedBy('4.125', 32)).toEqual([]);
        expect(strict.citedBy('4.125', 38)).toEqual(['4.130']);
      } finally {
        strict.close();
      }
      const startup = Store.open(seeded.file, { allowSchemaUpgrade: true });
      try {
        expect(startup.citedBy('4.125', 32)).toEqual(['4.130']);
        expect(startup.citedBy('4.125', 38)).toEqual([]);
      } finally {
        startup.close();
      }
    } finally {
      seeded.cleanup();
    }
  });

  it('shape-repairs a v2-shaped edge table on a v3-stamped file', () => {
    const seeded = seedTwoSections(38);
    try {
      const raw = new DatabaseSync(seeded.file);
      raw.exec(`
        CREATE TEMP TABLE edges_backup AS
          SELECT citing_id, cited_citation FROM section_references;
        DROP TABLE section_references;
        CREATE TABLE section_references (
          citing_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
          cited_citation TEXT NOT NULL,
          PRIMARY KEY (citing_id, cited_citation)
        ) WITHOUT ROWID;
        INSERT INTO section_references SELECT * FROM edges_backup;
      `);
      raw.close();
      const startup = Store.open(seeded.file, { allowSchemaUpgrade: true });
      try {
        expect(startup.citedBy('4.125')).toEqual(['4.130']);
      } finally {
        startup.close();
      }
    } finally {
      seeded.cleanup();
    }
  });

  it('shape-repairs a zero-section file so sync can recover it', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-free-repair394-zero-'));
    const file = path.join(dir, 'index.sqlite');
    try {
      Store.open(file).close();
      const raw = new DatabaseSync(file);
      raw.exec(`
        DROP TABLE section_references;
        CREATE TABLE section_references (
          citing_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
          cited_citation TEXT NOT NULL,
          PRIMARY KEY (citing_id, cited_citation)
        ) WITHOUT ROWID;
      `);
      raw.close();
      const startup = Store.open(file, { allowSchemaUpgrade: true });
      try {
        expect(startup.citedBy('4.125')).toEqual([]);
        startup.replaceAll(
          [
            makeSection({ citation: '4.125', heading: 'Diagnosis.', text: 'Target.' }),
            makeSection({
              citation: '4.130',
              heading: 'Evaluation.',
              text: 'See § 4.125 for details.',
            }),
          ],
          '2026-01-01',
          { issue_date: '2026-01-01', synced_at: new Date().toISOString() },
        );
        expect(startup.citedBy('4.125')).toEqual(['4.130']);
      } finally {
        startup.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('repairs a missing FTS docsize shadow instead of throwing on every open', () => {
    const seeded = seedTwoSections(38);
    try {
      const raw = openFixtureDb(seeded.file);
      raw.exec(
        "PRAGMA writable_schema = ON; DELETE FROM sqlite_master WHERE name = 'sections_fts_docsize'; PRAGMA writable_schema = OFF; VACUUM;",
      );
      raw.close();
      const startup = Store.open(seeded.file, { allowSchemaUpgrade: true });
      try {
        expect(startup.search({ query: 'diagnosis', page: 1, perPage: 10 }).total).toBeGreaterThan(
          0,
        );
      } finally {
        startup.close();
      }
    } finally {
      seeded.cleanup();
    }
  });

  it('repairs NULL citing_title values (null-safe mismatch detection)', () => {
    const seeded = seedTwoSections(32);
    try {
      const raw = new DatabaseSync(seeded.file);
      raw.exec(`
        CREATE TEMP TABLE edges_backup AS
          SELECT citing_id, cited_citation FROM section_references;
        DROP TABLE section_references;
        CREATE TABLE section_references (
          citing_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
          citing_title INTEGER,
          cited_citation TEXT NOT NULL,
          PRIMARY KEY (citing_id, cited_citation)
        ) WITHOUT ROWID;
        INSERT INTO section_references
          SELECT citing_id, NULL, cited_citation FROM edges_backup;
      `);
      raw.close();
      const startup = Store.open(seeded.file, { allowSchemaUpgrade: true });
      try {
        expect(startup.citedBy('4.125', 32)).toEqual(['4.130']);
      } finally {
        startup.close();
      }
    } finally {
      seeded.cleanup();
    }
  });

  it('repairs a missing FTS docsize shadow even with zero sections, so sync can recover', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cfr-free-repair394-zero-fts-'));
    const file = path.join(dir, 'index.sqlite');
    try {
      Store.open(file).close();
      const raw = openFixtureDb(file);
      raw.exec(
        "PRAGMA writable_schema = ON; DELETE FROM sqlite_master WHERE name = 'sections_fts_docsize'; PRAGMA writable_schema = OFF; VACUUM;",
      );
      raw.close();
      const startup = Store.open(file, { allowSchemaUpgrade: true });
      try {
        startup.replaceAll(
          [makeSection({ citation: '4.125', heading: 'Diagnosis.', text: 'Diagnosis body.' })],
          '2026-01-01',
          { issue_date: '2026-01-01', synced_at: new Date().toISOString() },
        );
        expect(startup.search({ query: 'diagnosis', page: 1, perPage: 10 }).total).toBeGreaterThan(
          0,
        );
      } finally {
        startup.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('adoption recreates a missing FTS shadow instead of failing every open', () => {
    const v2 = makeV2File();
    try {
      const raw = openFixtureDb(v2.file);
      // Simulate the missing shadow via writable_schema: newer SQLite
      // (Node 24) refuses DROP TABLE on FTS shadow tables directly.
      raw.exec(
        "PRAGMA writable_schema = ON; DELETE FROM sqlite_master WHERE name = 'sections_fts_docsize'; PRAGMA writable_schema = OFF; VACUUM;",
      );
      raw.close();
      const store = Store.open(v2.file, { allowSchemaUpgrade: true });
      try {
        expect(store.search({ query: 'diagnosis', page: 1, perPage: 10 }).total).toBeGreaterThan(0);
      } finally {
        store.close();
      }
      expect(rawVersion(v2.file)).toBe(SCHEMA_VERSION);
    } finally {
      v2.cleanup();
    }
  });

  it('adoption stamps a v3-shaped file with a missing shadow and still searches on first open', () => {
    const seeded = seedTwoSections(38);
    try {
      const raw = openFixtureDb(seeded.file);
      raw.exec(
        "PRAGMA writable_schema = ON; DELETE FROM sqlite_master WHERE name = 'sections_fts_docsize'; PRAGMA writable_schema = OFF; VACUUM; PRAGMA user_version = 2;",
      );
      raw.close();
      const store = Store.open(seeded.file, { allowSchemaUpgrade: true });
      try {
        expect(store.search({ query: 'diagnosis', page: 1, perPage: 10 }).total).toBeGreaterThan(0);
      } finally {
        store.close();
      }
    } finally {
      seeded.cleanup();
    }
  });

  it('rebuilds a just-created empty FTS index on startup open', () => {
    const seeded = seedTwoSections(38);
    try {
      const raw = new DatabaseSync(seeded.file);
      raw.exec('DROP TABLE sections_fts;');
      raw.close();
      const startup = Store.open(seeded.file, { allowSchemaUpgrade: true });
      try {
        expect(startup.search({ query: 'diagnosis', page: 1, perPage: 10 }).total).toBeGreaterThan(
          0,
        );
      } finally {
        startup.close();
      }
    } finally {
      seeded.cleanup();
    }
  });
});

describe('backed-up disposable upgrade (issue #383 roadmap remainder)', () => {
  it('failed adoption on a copy leaves the backup untouched; retry adopts with receipts intact', () => {
    const v2 = makeV2File();
    const disposable = path.join(path.dirname(v2.file), 'disposable-copy.sqlite');
    try {
      copyFileSync(v2.file, disposable);
      const backupHash = createHash('sha256').update(readFileSync(v2.file)).digest('hex');
      const receiptOf = (file: string): string => {
        const raw = new DatabaseSync(file, { readOnly: true });
        try {
          const row = raw
            .prepare("SELECT value FROM meta WHERE key = 'corpus_hash'")
            .get() as Record<string, unknown>;
          return String(row['value']);
        } finally {
          raw.close();
        }
      };
      const receipt = receiptOf(disposable);
      expect(receipt).toHaveLength(64);

      // Failure injection on the DISPOSABLE copy only: abort the edge backfill.
      const sabotage = new DatabaseSync(disposable);
      sabotage.exec(`
        CREATE TRIGGER sabotage_backup_upgrade
        BEFORE INSERT ON section_references
        BEGIN SELECT RAISE(ABORT, 'sabotage'); END;
      `);
      sabotage.close();
      expect(() => Store.open(disposable, { allowSchemaUpgrade: true })).toThrow();
      // Backup byte-identical, disposable still v2 with its rows intact.
      expect(createHash('sha256').update(readFileSync(v2.file)).digest('hex')).toBe(backupHash);
      expect(rawVersion(disposable)).toBe(2);

      // Remove the sabotage: the disposable adopts and every receipt still
      // describes its rows (recomputed from adopted content).
      const repair = new DatabaseSync(disposable);
      repair.exec('DROP TRIGGER sabotage_backup_upgrade;');
      repair.close();
      const store = Store.open(disposable, { allowSchemaUpgrade: true });
      try {
        expect(store.citedBy('4.125')).toEqual(['4.130']);
        expect(corpusHash(store.snapshotTextHashes(38))).toBe(receipt);
        expect(store.getMeta('corpus_hash')).toBe(receipt);
        expect(store.getMeta('title.38.corpus_hash')).toBe(receipt);
      } finally {
        store.close();
      }
      expect(rawVersion(disposable)).toBe(SCHEMA_VERSION);
      // The backup itself was never adopted or mutated by the rehearsal.
      expect(rawVersion(v2.file)).toBe(2);
      expect(createHash('sha256').update(readFileSync(v2.file)).digest('hex')).toBe(backupHash);
    } finally {
      v2.cleanup();
    }
  });
});
