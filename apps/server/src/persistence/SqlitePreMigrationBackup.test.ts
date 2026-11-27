// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";

import { migrationManifest, runMigrations } from "./Migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";
import {
  backupIfPendingMigrations,
  backupSqliteBeforeMigration,
} from "./SqlitePreMigrationBackup.ts";

const LATEST_MIGRATION_ID = Math.max(...migrationManifest.map(([id]) => id));
const BACKUP_FILE_PATTERN = /^statev2-before-m\d+-\d{8}T\d{9}Z(?:-\d+)?\.sqlite$/;

const makeTempDir = (prefix: string) => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));

describe("SqlitePreMigrationBackup", () => {
  it.effect("does not create backup when there are no pending migrations", () => {
    const tempDir = makeTempDir("t3-backup-no-pending-");
    const dbPath = NodePath.join(tempDir, "statev2.sqlite");
    const backupsDir = NodePath.join(tempDir, "backups");

    return Effect.gen(function* () {
      yield* runMigrations().pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      assert.isFalse(NodeFS.existsSync(backupsDir));

      const directResult = yield* backupIfPendingMigrations({ dbPath }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
      );
      assert.isFalse(directResult.created);
      assert.isNull(directResult.backupPath);
      assert.isFalse(NodeFS.existsSync(backupsDir));

      yield* Effect.void.pipe(
        Effect.provide(
          SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
        ),
      );
      assert.isFalse(NodeFS.existsSync(backupsDir));
    }).pipe(
      Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
    );
  });

  it("skips backup without creating backups directory for empty path, :memory:, missing, or 0-byte file", () => {
    const tempDir = makeTempDir("t3-backup-skip-");
    const missingDbPath = NodePath.join(tempDir, "statev2.sqlite");
    const zeroByteDbPath = NodePath.join(tempDir, "empty.sqlite");
    const backupsDir = NodePath.join(tempDir, "backups");

    try {
      const emptyResult = backupSqliteBeforeMigration({
        dbPath: "   ",
        targetMigrationId: LATEST_MIGRATION_ID,
      });
      assert.isFalse(emptyResult.created);
      assert.isNull(emptyResult.backupPath);

      const memoryResult = backupSqliteBeforeMigration({
        dbPath: ":memory:",
        targetMigrationId: LATEST_MIGRATION_ID,
      });
      assert.isFalse(memoryResult.created);
      assert.isNull(memoryResult.backupPath);

      const missingResult = backupSqliteBeforeMigration({
        dbPath: missingDbPath,
        targetMigrationId: LATEST_MIGRATION_ID,
      });
      assert.isFalse(missingResult.created);
      assert.isNull(missingResult.backupPath);

      NodeFS.writeFileSync(zeroByteDbPath, "");
      const zeroByteResult = backupSqliteBeforeMigration({
        dbPath: zeroByteDbPath,
        targetMigrationId: LATEST_MIGRATION_ID,
      });
      assert.isFalse(zeroByteResult.created);
      assert.isNull(zeroByteResult.backupPath);
      assert.equal(zeroByteResult.skippedReason, "source-empty");
      assert.isFalse(NodeFS.existsSync(backupsDir));
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it.effect(
    "does not create backups directory when opening a brand-new database via layerFromPath",
    () => {
      const tempDir = makeTempDir("t3-backup-fresh-");
      const dbPath = NodePath.join(tempDir, "statev2.sqlite");
      const backupsDir = NodePath.join(tempDir, "backups");

      return Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<{ readonly maxId: number }>`
            SELECT MAX(migration_id) AS maxId FROM effect_sql_migrations
          `;
          assert.equal(rows[0]?.maxId, LATEST_MIGRATION_ID);
        }).pipe(
          Effect.provide(
            SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
          ),
        );

        assert.isTrue(NodeFS.existsSync(dbPath));
        assert.isFalse(NodeFS.existsSync(backupsDir));
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true })),
        ),
      );
    },
  );

  it.effect(
    "creates readable sqlite snapshot with WAL data before running pending migrations",
    () => {
      const tempDir = makeTempDir("t3-backup-pending-");
      const dbPath = NodePath.join(tempDir, "statev2.sqlite");
      const backupsDir = NodePath.join(tempDir, "backups");

      return Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`PRAGMA journal_mode = WAL;`;
          yield* runMigrations({ toMigrationInclusive: 81 });
          yield* sql`CREATE TABLE qingzhou_backup_probe (id INTEGER PRIMARY KEY, note TEXT NOT NULL)`;
          yield* sql`INSERT INTO qingzhou_backup_probe (id, note) VALUES (1, 'before-migration-wal')`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

        // Keep an active WAL writer open while running a direct snapshot too.
        const writer = new NodeSqlite.DatabaseSync(dbPath);
        try {
          writer.exec(
            "PRAGMA journal_mode = WAL; INSERT INTO qingzhou_backup_probe (id, note) VALUES (2, 'uncheckpointed-wal');",
          );
          const fixedNow = () =>
            DateTime.toDateUtc(DateTime.makeUnsafe("2026-11-28T03:15:48.123Z"));
          const first = backupSqliteBeforeMigration({
            dbPath,
            targetMigrationId: LATEST_MIGRATION_ID,
            now: fixedNow,
          });
          const second = backupSqliteBeforeMigration({
            dbPath,
            targetMigrationId: LATEST_MIGRATION_ID,
            now: fixedNow,
          });
          assert.isTrue(first.created);
          assert.isNotNull(first.backupPath);
          assert.isTrue(second.created);
          assert.isNotNull(second.backupPath);
          assert.notEqual(first.backupPath, second.backupPath);
          assert.match(NodePath.basename(first.backupPath!), BACKUP_FILE_PATTERN);
          assert.match(NodePath.basename(second.backupPath!), BACKUP_FILE_PATTERN);

          const snap = new NodeSqlite.DatabaseSync(first.backupPath!, { readOnly: true });
          try {
            const rows = snap
              .prepare("SELECT id, note FROM qingzhou_backup_probe ORDER BY id")
              .all();
            assert.deepEqual(rows, [
              { id: 1, note: "before-migration-wal" },
              { id: 2, note: "uncheckpointed-wal" },
            ]);
          } finally {
            snap.close();
          }
        } finally {
          writer.close();
        }

        // Remove manual snapshots and verify SqlitePersistence.layerFromPath creates a snapshot before migrating.
        NodeFS.rmSync(backupsDir, { recursive: true, force: true });

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<{ readonly maxId: number }>`
            SELECT MAX(migration_id) AS maxId FROM effect_sql_migrations
          `;
          assert.equal(rows[0]?.maxId, LATEST_MIGRATION_ID);
        }).pipe(
          Effect.provide(
            SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
          ),
        );

        assert.isTrue(NodeFS.existsSync(backupsDir));
        const files = NodeFS.readdirSync(backupsDir);
        assert.equal(files.length, 1);
        assert.match(files[0]!, BACKUP_FILE_PATTERN);
        assert.include(files[0]!, `statev2-before-m${LATEST_MIGRATION_ID}-`);

        const preMigrationSnap = new NodeSqlite.DatabaseSync(NodePath.join(backupsDir, files[0]!), {
          readOnly: true,
        });
        try {
          const maxRow = preMigrationSnap
            .prepare("SELECT MAX(migration_id) AS maxId FROM effect_sql_migrations")
            .get() as { readonly maxId: number } | undefined;
          assert.equal(maxRow?.maxId, 81);
          const probeRows = preMigrationSnap
            .prepare("SELECT id, note FROM qingzhou_backup_probe ORDER BY id")
            .all();
          assert.deepEqual(probeRows, [
            { id: 1, note: "before-migration-wal" },
            { id: 2, note: "uncheckpointed-wal" },
          ]);
        } finally {
          preMigrationSnap.close();
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true })),
        ),
      );
    },
  );

  it("prunes oldest backups keeping at most 5 snapshots and removes leftover tmp files", () => {
    const tempDir = makeTempDir("t3-backup-prune-");
    const dbPath = NodePath.join(tempDir, "statev2.sqlite");
    const backupsDir = NodePath.join(tempDir, "backups");

    try {
      const db = new NodeSqlite.DatabaseSync(dbPath);
      try {
        db.exec("CREATE TABLE items(id INTEGER PRIMARY KEY); INSERT INTO items VALUES (42);");
      } finally {
        db.close();
      }

      NodeFS.mkdirSync(backupsDir, { recursive: true });
      const oldNames = [
        "statev2-before-m113-20261121T010000000Z.sqlite",
        "statev2-before-m114-20261122T010000000Z.sqlite",
        "statev2-before-m115-20261123T010000000Z.sqlite",
        "statev2-before-m116-20261124T010000000Z.sqlite",
        "statev2-before-m117-20261125T010000000Z.sqlite",
        "statev2-before-m118-20261126T010000000Z.sqlite",
      ];
      for (const name of oldNames) {
        NodeFS.writeFileSync(NodePath.join(backupsDir, name), "old-backup");
      }
      const leftoverTmp = ".tmp-99999999-deadbeef.sqlite";
      const activeSameProcessTmp = `.tmp-${process.pid}-active01.sqlite`;
      const unrelatedFile = "notes.txt";
      NodeFS.writeFileSync(NodePath.join(backupsDir, leftoverTmp), "partial");
      NodeFS.writeFileSync(NodePath.join(backupsDir, activeSameProcessTmp), "in-flight");
      NodeFS.writeFileSync(NodePath.join(backupsDir, unrelatedFile), "keep");

      const result = backupSqliteBeforeMigration({
        dbPath,
        targetMigrationId: 119,
        now: () => DateTime.toDateUtc(DateTime.makeUnsafe("2026-11-27T01:00:00.000Z")),
      });

      assert.isTrue(result.created);
      assert.equal(
        NodePath.basename(result.backupPath!),
        "statev2-before-m119-20261127T010000000Z.sqlite",
      );
      assert.deepEqual(
        result.prunedPaths.map((filePath) => NodePath.basename(filePath)).sort(),
        [oldNames[0]!, oldNames[1]!].sort(),
      );

      const remaining = NodeFS.readdirSync(backupsDir).sort();
      assert.deepEqual(
        remaining,
        [
          activeSameProcessTmp,
          unrelatedFile,
          oldNames[2]!,
          oldNames[3]!,
          oldNames[4]!,
          oldNames[5]!,
          "statev2-before-m119-20261127T010000000Z.sqlite",
        ].sort(),
      );
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("prunes by UTC timestamp across 2-digit/3-digit migration ids and orders same-ms numeric suffixes numerically", () => {
    const tempDir = makeTempDir("t3-backup-prune-order-");
    const dbPath = NodePath.join(tempDir, "statev2.sqlite");
    const backupsDir = NodePath.join(tempDir, "backups");

    try {
      const db = new NodeSqlite.DatabaseSync(dbPath);
      try {
        db.exec("CREATE TABLE items(id INTEGER PRIMARY KEY); INSERT INTO items VALUES (1);");
      } finally {
        db.close();
      }

      // Case 1: m95..m99 (older timestamps) + newly created m120 (newer timestamp).
      // ASCII sorting would put "m99" ahead of "m120" and prune the brand-new m120 snapshot.
      NodeFS.mkdirSync(backupsDir, { recursive: true });
      const twoDigitNames = [
        "statev2-before-m95-20261120T010000000Z.sqlite",
        "statev2-before-m96-20261121T010000000Z.sqlite",
        "statev2-before-m97-20261122T010000000Z.sqlite",
        "statev2-before-m98-20261123T010000000Z.sqlite",
        "statev2-before-m99-20261124T010000000Z.sqlite",
      ];
      for (const name of twoDigitNames) {
        NodeFS.writeFileSync(NodePath.join(backupsDir, name), "older");
      }

      const m120Result = backupSqliteBeforeMigration({
        dbPath,
        targetMigrationId: 120,
        now: () => DateTime.toDateUtc(DateTime.makeUnsafe("2026-11-28T01:00:00.000Z")),
      });

      assert.isTrue(m120Result.created);
      assert.equal(
        NodePath.basename(m120Result.backupPath!),
        "statev2-before-m120-20261128T010000000Z.sqlite",
      );
      assert.deepEqual(
        m120Result.prunedPaths.map((filePath) => NodePath.basename(filePath)),
        [twoDigitNames[0]!],
      );
      assert.deepEqual(
        NodeFS.readdirSync(backupsDir).sort(),
        [
          twoDigitNames[1]!,
          twoDigitNames[2]!,
          twoDigitNames[3]!,
          twoDigitNames[4]!,
          "statev2-before-m120-20261128T010000000Z.sqlite",
        ].sort(),
      );

      // Case 2: Same-millisecond numeric suffixes must sort numerically (10 > 2 > 1 > unsuffixed).
      NodeFS.rmSync(backupsDir, { recursive: true, force: true });
      NodeFS.mkdirSync(backupsDir, { recursive: true });
      const sameMsPrefix = "statev2-before-m120-20261128T020000000Z";
      const existingSameMs = [
        `${sameMsPrefix}.sqlite`,
        `${sameMsPrefix}-1.sqlite`,
        `${sameMsPrefix}-2.sqlite`,
        `${sameMsPrefix}-10.sqlite`,
      ];
      for (const name of existingSameMs) {
        NodeFS.writeFileSync(NodePath.join(backupsDir, name), "same-ms");
      }

      // Next available suffix is -3; keeping maxBackups=3 must retain -10, -3, -2 and prune unsuffixed and -1.
      const sameMsResult = backupSqliteBeforeMigration({
        dbPath,
        targetMigrationId: 120,
        maxBackups: 3,
        now: () => DateTime.toDateUtc(DateTime.makeUnsafe("2026-11-28T02:00:00.000Z")),
      });

      assert.isTrue(sameMsResult.created);
      assert.equal(NodePath.basename(sameMsResult.backupPath!), `${sameMsPrefix}-3.sqlite`);
      assert.deepEqual(
        sameMsResult.prunedPaths.map((filePath) => NodePath.basename(filePath)).sort(),
        [`${sameMsPrefix}.sqlite`, `${sameMsPrefix}-1.sqlite`].sort(),
      );
      assert.deepEqual(
        NodeFS.readdirSync(backupsDir).sort(),
        [
          `${sameMsPrefix}-10.sqlite`,
          `${sameMsPrefix}-2.sqlite`,
          `${sameMsPrefix}-3.sqlite`,
        ].sort(),
      );
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it.effect(
    "logs warning and resolves without throwing when backup directory is unwritable",
    () => {
      const tempDir = makeTempDir("t3-backup-unwritable-");
      const dbPath = NodePath.join(tempDir, "statev2.sqlite");
      const blockingFile = NodePath.join(tempDir, "backups");

      return Effect.gen(function* () {
        yield* runMigrations({ toMigrationInclusive: 81 }).pipe(
          Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
        );
        // Occupy the backups path with a regular file so mkdirSync fails.
        NodeFS.writeFileSync(blockingFile, "not a directory");

        const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
          const direct = backupSqliteBeforeMigration({
            dbPath,
            targetMigrationId: LATEST_MIGRATION_ID,
          });
          assert.isFalse(direct.created);
          assert.isNull(direct.backupPath);
          assert.equal(direct.skippedReason, "failed");
          assert.isTrue(warnSpy.mock.calls.length > 0);
        } finally {
          warnSpy.mockRestore();
        }

        // End-to-end startup must log a warning and still complete migrations without failing.
        const warningMessages: Array<string> = [];
        const testLogger = Logger.make((options) => {
          if (options.logLevel === "Warn") {
            warningMessages.push(String(options.message));
          }
        });

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<{ readonly maxId: number }>`
            SELECT MAX(migration_id) AS maxId FROM effect_sql_migrations
          `;
          assert.equal(rows[0]?.maxId, LATEST_MIGRATION_ID);
        }).pipe(
          Effect.provide(
            SqlitePersistence.layerFromPath(dbPath).pipe(
              Layer.provide(NodeServices.layer),
              Layer.provide(Logger.layer([testLogger], { mergeWithExisting: false })),
            ),
          ),
        );

        assert.isAbove(warningMessages.length, 0);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true })),
        ),
      );
    },
  );
});
