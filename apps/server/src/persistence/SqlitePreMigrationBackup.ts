// @effect-diagnostics nodeBuiltinImport:off - synchronous pre-migration snapshot uses node:sqlite VACUUM INTO.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { hasPendingMigrations, migrationManifest } from "./Migrations.ts";

const DEFAULT_MAX_BACKUPS = 5;
const BACKUP_DIR_NAME = "backups";
const BACKUP_FILE_PATTERN = /^statev2-before-m\d+-.*\.sqlite$/;
const PARSED_BACKUP_FILE_PATTERN =
  /^statev2-before-m(\d+)-(\d{8}T\d{9}Z)(?:-(\d+|[0-9a-f]+))?\.sqlite$/;
const TEMP_FILE_PATTERN = /^\.tmp-(?:(\d+)-)?.*\.sqlite(?:-(?:wal|shm|journal))?$/;
const LATEST_MIGRATION_ID = Math.max(...migrationManifest.map(([id]) => id));

export interface BackupSqliteBeforeMigrationInput {
  readonly dbPath: string;
  readonly targetMigrationId: number;
  readonly maxBackups?: number | undefined;
  readonly now?: (() => Date) | undefined;
  readonly onWarning?:
    | ((message: string, details?: Readonly<Record<string, unknown>>) => void)
    | undefined;
}

export type BackupSkipReason =
  | "empty-path"
  | "in-memory"
  | "source-missing"
  | "source-empty"
  | "no-pending-migrations"
  | "failed";

export interface BackupSqliteBeforeMigrationResult {
  readonly created: boolean;
  readonly backupPath: string | null;
  readonly prunedPaths: ReadonlyArray<string>;
  readonly skippedReason?: BackupSkipReason | undefined;
  readonly warning?: string | undefined;
}

export interface BackupIfPendingMigrationsInput {
  readonly dbPath: string;
  readonly targetMigrationId?: number | undefined;
  readonly maxBackups?: number | undefined;
  readonly now?: (() => Date) | undefined;
  readonly existedBeforeOpen?: boolean | undefined;
}

const isInMemoryPath = (dbPath: string): boolean =>
  dbPath === ":memory:" || dbPath.startsWith("file::memory:") || dbPath.includes("mode=memory");

const formatUtcTimestamp = (date: Date): string => date.toISOString().replace(/[-:.]/g, "");

const compareDescending = (a: string, b: string): number => (b < a ? -1 : b > a ? 1 : 0);

const normalizeMaxBackups = (maxBackups?: number): number =>
  maxBackups !== undefined && Number.isFinite(maxBackups)
    ? Math.max(1, Math.floor(maxBackups))
    : DEFAULT_MAX_BACKUPS;

const formatError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isProcessAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

const removeSqliteArtifacts = (filePath: string): void => {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    try {
      NodeFS.rmSync(`${filePath}${suffix}`, { force: true });
    } catch {
      // Best-effort cleanup only.
    }
  }
};

const resolveUniqueBackupPath = (
  backupDir: string,
  targetMigrationId: number,
  timestamp: string,
): string => {
  const safeMigrationId = Number.isFinite(targetMigrationId)
    ? Math.max(0, Math.trunc(targetMigrationId))
    : 0;
  const prefix = `statev2-before-m${safeMigrationId}-${timestamp}`;
  const primaryPath = NodePath.join(backupDir, `${prefix}.sqlite`);
  if (!NodeFS.existsSync(primaryPath)) return primaryPath;
  for (let suffix = 1; suffix <= 1000; suffix++) {
    const candidate = NodePath.join(backupDir, `${prefix}-${suffix}.sqlite`);
    if (!NodeFS.existsSync(candidate)) return candidate;
  }
  return NodePath.join(backupDir, `${prefix}-${NodeCrypto.randomBytes(4).toString("hex")}.sqlite`);
};

const emitDefaultWarning = (message: string, details?: Readonly<Record<string, unknown>>): void => {
  // @effect-diagnostics-next-line globalConsole:off -- standalone sync fallback when called outside Effect.
  console.warn(...(details !== undefined ? [message, details] : [message]));
};

interface BackupEntrySortKey {
  readonly entry: string;
  readonly sortEpochMs: number;
  readonly suffixOrder: number;
  readonly mtimeMs: number;
}

const parseBackupTimestampMs = (timestamp: string): number | null => {
  const iso = `${timestamp.slice(0, 4)}-${timestamp.slice(4, 6)}-${timestamp.slice(6, 8)}T${timestamp.slice(9, 11)}:${timestamp.slice(11, 13)}:${timestamp.slice(13, 15)}.${timestamp.slice(15, 18)}Z`;
  const parsed = DateTime.make(iso);
  return Option.isSome(parsed) ? DateTime.toEpochMillis(parsed.value) : null;
};

const readBackupMtimeMs = (backupDir: string, entry: string): number => {
  try {
    return NodeFS.statSync(NodePath.join(backupDir, entry)).mtimeMs;
  } catch {
    return 0;
  }
};

const buildBackupSortKey = (backupDir: string, entry: string): BackupEntrySortKey => {
  const mtimeMs = readBackupMtimeMs(backupDir, entry);
  const match = PARSED_BACKUP_FILE_PATTERN.exec(entry);
  if (match === null) {
    return { entry, sortEpochMs: mtimeMs, suffixOrder: -1, mtimeMs };
  }
  const timestampMs = match[2] !== undefined ? parseBackupTimestampMs(match[2]) : null;
  if (timestampMs === null) {
    return { entry, sortEpochMs: mtimeMs, suffixOrder: -1, mtimeMs };
  }
  const rawSuffix = match[3];
  const suffixOrder =
    rawSuffix === undefined
      ? 0
      : /^\d+$/.test(rawSuffix)
        ? Number(rawSuffix)
        : Number.POSITIVE_INFINITY;
  return { entry, sortEpochMs: timestampMs, suffixOrder, mtimeMs };
};

const compareBackupEntriesDescending = (a: BackupEntrySortKey, b: BackupEntrySortKey): number => {
  if (a.sortEpochMs !== b.sortEpochMs) return b.sortEpochMs - a.sortEpochMs;
  if (a.suffixOrder !== b.suffixOrder) return b.suffixOrder - a.suffixOrder;
  if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs;
  return compareDescending(a.entry, b.entry);
};

const pruneBackupsAndTempFiles = (
  backupDir: string,
  maxBackups: number,
  warn: (message: string, details?: Readonly<Record<string, unknown>>) => void,
): ReadonlyArray<string> => {
  const prunedPaths: Array<string> = [];
  let entries: Array<string>;
  try {
    entries = NodeFS.readdirSync(backupDir);
  } catch (error) {
    warn("Failed to scan SQLite backup directory for pruning.", {
      backupDir,
      error: formatError(error),
    });
    return prunedPaths;
  }

  for (const entry of entries) {
    const tempMatch = TEMP_FILE_PATTERN.exec(entry);
    if (tempMatch === null) continue;
    const pid = tempMatch[1] !== undefined ? Number(tempMatch[1]) : undefined;
    if (pid !== undefined && isProcessAlive(pid)) continue;
    try {
      NodeFS.rmSync(NodePath.join(backupDir, entry), { force: true });
    } catch (error) {
      warn("Failed to clean up leftover SQLite backup temp file.", {
        backupDir,
        entry,
        error: formatError(error),
      });
    }
  }

  const backups = entries
    .filter((entry) => BACKUP_FILE_PATTERN.test(entry))
    .map((entry) => buildBackupSortKey(backupDir, entry))
    .sort(compareBackupEntriesDescending);
  for (const { entry } of backups.slice(maxBackups)) {
    const fullPath = NodePath.join(backupDir, entry);
    try {
      NodeFS.rmSync(fullPath, { force: true });
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        NodeFS.rmSync(`${fullPath}${suffix}`, { force: true });
      }
      prunedPaths.push(fullPath);
    } catch (error) {
      warn("Failed to prune old SQLite pre-migration backup.", {
        path: fullPath,
        error: formatError(error),
      });
    }
  }

  return prunedPaths;
};

/**
 * Takes an atomic read-only `VACUUM INTO` snapshot of an existing SQLite database before schema
 * migrations run, then prunes older backups to keep at most `maxBackups` (default 5).
 * Never throws: any failure is logged as a warning so server startup is never blocked.
 */
export function backupSqliteBeforeMigration(
  input: BackupSqliteBeforeMigrationInput,
): BackupSqliteBeforeMigrationResult {
  const warn = input.onWarning ?? emitDefaultWarning;
  const trimmedPath = input.dbPath.trim();
  if (trimmedPath.length === 0) {
    return {
      created: false,
      backupPath: null,
      prunedPaths: [],
      skippedReason: "empty-path",
    };
  }
  if (isInMemoryPath(trimmedPath)) {
    return {
      created: false,
      backupPath: null,
      prunedPaths: [],
      skippedReason: "in-memory",
    };
  }
  if (!NodeFS.existsSync(trimmedPath)) {
    return {
      created: false,
      backupPath: null,
      prunedPaths: [],
      skippedReason: "source-missing",
    };
  }

  const backupDir = NodePath.join(NodePath.dirname(trimmedPath), BACKUP_DIR_NAME);
  let tmpPath: string | null = null;
  let db: NodeSqlite.DatabaseSync | undefined;

  try {
    const sourceStat = NodeFS.statSync(trimmedPath);
    if (!sourceStat.isFile()) {
      return {
        created: false,
        backupPath: null,
        prunedPaths: [],
        skippedReason: "source-missing",
      };
    }
    if (sourceStat.size === 0) {
      return {
        created: false,
        backupPath: null,
        prunedPaths: [],
        skippedReason: "source-empty",
      };
    }

    NodeFS.mkdirSync(backupDir, { recursive: true });
    tmpPath = NodePath.join(
      backupDir,
      `.tmp-${process.pid}-${NodeCrypto.randomBytes(4).toString("hex")}.sqlite`,
    );

    db = new NodeSqlite.DatabaseSync(trimmedPath, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 5000;");
    db.prepare("VACUUM INTO ?").run(tmpPath);
    db.close();
    db = undefined;

    const timestamp = formatUtcTimestamp(
      input.now !== undefined ? input.now() : DateTime.toDateUtc(DateTime.nowUnsafe()),
    );
    const finalPath = resolveUniqueBackupPath(backupDir, input.targetMigrationId, timestamp);
    NodeFS.renameSync(tmpPath, finalPath);
    tmpPath = null;

    const prunedPaths = pruneBackupsAndTempFiles(
      backupDir,
      normalizeMaxBackups(input.maxBackups),
      warn,
    );

    return {
      created: true,
      backupPath: finalPath,
      prunedPaths,
    };
  } catch (error) {
    if (db !== undefined) {
      try {
        db.close();
      } catch {
        // Ignore close errors while recovering from snapshot failure.
      }
    }
    if (tmpPath !== null) {
      removeSqliteArtifacts(tmpPath);
    }
    const reason = formatError(error);
    warn("Failed to create pre-migration SQLite backup; continuing startup without backup.", {
      dbPath: trimmedPath,
      backupDir,
      targetMigrationId: input.targetMigrationId,
      error: reason,
    });
    return {
      created: false,
      backupPath: null,
      prunedPaths: [],
      skippedReason: "failed",
      warning: reason,
    };
  }
}

/**
 * Effect helper for SQLite persistence startup: checks whether migrations are pending and, only
 * when they are (for an existing on-disk database), takes a pre-migration snapshot.
 */
export const backupIfPendingMigrations = Effect.fn("SqlitePersistence.backupIfPendingMigrations")(
  function* (input: BackupIfPendingMigrationsInput) {
    const trimmedPath = input.dbPath.trim();
    if (trimmedPath.length === 0) {
      return {
        created: false,
        backupPath: null,
        prunedPaths: [] as ReadonlyArray<string>,
        skippedReason: "empty-path" as const,
      } satisfies BackupSqliteBeforeMigrationResult;
    }
    if (isInMemoryPath(trimmedPath)) {
      return {
        created: false,
        backupPath: null,
        prunedPaths: [] as ReadonlyArray<string>,
        skippedReason: "in-memory" as const,
      } satisfies BackupSqliteBeforeMigrationResult;
    }
    if (input.existedBeforeOpen === false) {
      return {
        created: false,
        backupPath: null,
        prunedPaths: [] as ReadonlyArray<string>,
        skippedReason: "source-missing" as const,
      } satisfies BackupSqliteBeforeMigrationResult;
    }

    const pending = yield* hasPendingMigrations();
    if (!pending) {
      return {
        created: false,
        backupPath: null,
        prunedPaths: [] as ReadonlyArray<string>,
        skippedReason: "no-pending-migrations" as const,
      } satisfies BackupSqliteBeforeMigrationResult;
    }

    const targetMigrationId = input.targetMigrationId ?? LATEST_MIGRATION_ID;
    const warnings: Array<{
      readonly message: string;
      readonly details?: Readonly<Record<string, unknown>> | undefined;
    }> = [];

    const result = yield* Effect.sync(() =>
      backupSqliteBeforeMigration({
        dbPath: trimmedPath,
        targetMigrationId,
        maxBackups: input.maxBackups,
        now: input.now,
        onWarning: (message, details) => {
          warnings.push({ message, details });
        },
      }),
    );

    for (const warning of warnings) {
      yield* Effect.logWarning(warning.message).pipe(
        warning.details !== undefined ? Effect.annotateLogs(warning.details) : (effect) => effect,
      );
    }

    if (result.created && result.backupPath !== null) {
      yield* Effect.logInfo("Created pre-migration SQLite backup").pipe(
        Effect.annotateLogs({
          dbPath: trimmedPath,
          backupPath: result.backupPath,
          targetMigrationId,
          prunedCount: result.prunedPaths.length,
        }),
      );
    }

    return result;
  },
);
