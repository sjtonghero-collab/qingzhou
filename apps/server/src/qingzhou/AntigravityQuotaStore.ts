import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

const ANTIGRAVITY_QUOTA_CACHE_FILENAME = "antigravity-quota-cache.json";

export const AntigravityQuotaBucketSchema = Schema.Struct({
  window: Schema.String,
  remainingPercent: Schema.Number,
  resetsAt: Schema.NullOr(Schema.String),
});
export type AntigravityQuotaBucket = typeof AntigravityQuotaBucketSchema.Type;

export const AntigravityQuotaPoolSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  buckets: Schema.Array(AntigravityQuotaBucketSchema),
});
export type AntigravityQuotaPool = typeof AntigravityQuotaPoolSchema.Type;

export const AntigravityQuotaEntrySchema = Schema.Struct({
  instanceId: Schema.String,
  queriedAt: Schema.String,
  pools: Schema.Array(AntigravityQuotaPoolSchema),
});
export type AntigravityQuotaEntry = typeof AntigravityQuotaEntrySchema.Type;

const AntigravityQuotaCacheDocumentSchema = Schema.Struct({
  version: Schema.Literal(1),
  entries: Schema.Record(Schema.String, AntigravityQuotaEntrySchema),
});

const decodeCacheFile = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AntigravityQuotaCacheDocumentSchema),
);
const encodeCacheDocument = Schema.encodeEffect(
  Schema.fromJsonString(AntigravityQuotaCacheDocumentSchema),
);

export class AntigravityQuotaStoreError extends Schema.TaggedError<AntigravityQuotaStoreError>()(
  "AntigravityQuotaStoreError",
  {
    operation: Schema.Literals(["read", "write"]),
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {}

const isAntigravityQuotaStoreError = Schema.is(AntigravityQuotaStoreError);

export interface AntigravityQuotaStoreShape {
  readonly read: Effect.Effect<
    Readonly<Record<string, AntigravityQuotaEntry>>,
    AntigravityQuotaStoreError
  >;
  readonly upsert: (
    entry: AntigravityQuotaEntry,
  ) => Effect.Effect<Readonly<Record<string, AntigravityQuotaEntry>>, AntigravityQuotaStoreError>;
}

export class AntigravityQuotaStore extends Context.Service<
  AntigravityQuotaStore,
  AntigravityQuotaStoreShape
>()("t3/qingzhou/AntigravityQuotaStore") {}

const formatUtcTimestamp = (date: Date): string => date.toISOString().replace(/[-:.]/g, "");

const randomHex = (byteLength = 6): string => {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const make = Effect.fn("AntigravityQuotaStore.make")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lock = yield* Semaphore.make(1);
  const filePath = path.join(stateDir, ANTIGRAVITY_QUOTA_CACHE_FILENAME);

  const backupCorruptFile = Effect.fn("AntigravityQuotaStore.backupCorruptFile")(function* (
    parseError: unknown,
  ) {
    const timestamp = formatUtcTimestamp(DateTime.toDateUtc(yield* DateTime.now));
    const baseBackupPath = `${filePath}.corrupt.${timestamp}`;
    const alreadyExists = yield* fs.exists(baseBackupPath).pipe(Effect.orElseSucceed(() => false));
    const backupPath = alreadyExists ? `${baseBackupPath}.${randomHex(3)}` : baseBackupPath;

    yield* fs.rename(filePath, backupPath).pipe(Effect.ignore);
    yield* Effect.logWarning(
      "Backed up corrupted antigravity-quota-cache.json and returned empty quota cache",
      { filePath, backupPath, cause: parseError },
    );
  });

  const readUnlocked = Effect.gen(function* () {
    const content = yield* fs.readFileString(filePath).pipe(
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed<string | null>(null)
            : Effect.fail(
                new AntigravityQuotaStoreError({
                  operation: "read",
                  path: filePath,
                  cause: error,
                }),
              ),
      }),
    );

    if (content === null) {
      return {} as Record<string, AntigravityQuotaEntry>;
    }

    const decoded = yield* decodeCacheFile(content).pipe(
      Effect.matchEffect({
        onFailure: (error) => backupCorruptFile(error).pipe(Effect.as(null)),
        onSuccess: (value) => Effect.succeed(value),
      }),
    );

    if (decoded === null) {
      return {} as Record<string, AntigravityQuotaEntry>;
    }

    return { ...decoded.entries };
  });

  const read = lock.withPermits(1)(readUnlocked);

  const upsert = (entry: AntigravityQuotaEntry) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* readUnlocked;
        const next: Record<string, AntigravityQuotaEntry> = {
          ...current,
          [entry.instanceId]: entry,
        };
        const serialized = `${yield* encodeCacheDocument({ version: 1, entries: next })}\n`;
        const tmpPath = path.join(
          stateDir,
          `.antigravity-quota-cache.${process.pid}.${randomHex(6)}.tmp`,
        );

        yield* fs.makeDirectory(stateDir, { recursive: true });
        yield* fs.writeFileString(tmpPath, serialized).pipe(
          Effect.andThen(fs.rename(tmpPath, filePath)),
          Effect.onError(() => fs.remove(tmpPath, { force: true }).pipe(Effect.ignore)),
        );

        return next as Readonly<Record<string, AntigravityQuotaEntry>>;
      }).pipe(
        Effect.mapError((cause) =>
          isAntigravityQuotaStoreError(cause)
            ? cause
            : new AntigravityQuotaStoreError({
                operation: "write",
                path: filePath,
                cause,
              }),
        ),
      ),
    );

  return AntigravityQuotaStore.of({
    read,
    upsert,
  });
});

export const layer = Layer.effect(
  AntigravityQuotaStore,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return yield* make(config.stateDir);
  }),
);
