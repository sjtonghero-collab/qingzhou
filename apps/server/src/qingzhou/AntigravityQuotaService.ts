import { ProviderInstanceId } from "@t3tools/contracts";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import { resolveAntigravityInstanceDirectories } from "../provider/antigravityAuthSupport.ts";
import * as AntigravityQuotaStore from "./AntigravityQuotaStore.ts";
import type {
  AntigravityQuotaBucket,
  AntigravityQuotaEntry,
  AntigravityQuotaPool,
} from "./AntigravityQuotaStore.ts";

const INSTANCE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_CLI_OUTPUT_BYTES = 1024 * 1024;
const WINDOW_SORT_ORDER: Record<string, number> = {
  "5h": 0,
  weekly: 1,
};

export type AntigravityQuotaRefreshFailureReason =
  | "invalid_instance"
  | "not_signed_in"
  | "cli_not_found"
  | "auth_expired"
  | "timeout"
  | "query_failed";

export class AntigravityQuotaRefreshError extends Schema.TaggedError<AntigravityQuotaRefreshError>()(
  "AntigravityQuotaRefreshError",
  {
    reason: Schema.Literals([
      "invalid_instance",
      "not_signed_in",
      "cli_not_found",
      "auth_expired",
      "timeout",
      "query_failed",
    ]),
    message: Schema.String,
  },
) {}

const isAntigravityQuotaRefreshError = Schema.is(AntigravityQuotaRefreshError);

export interface AntigravityQuotaCliResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface AntigravityQuotaRunnerInput {
  readonly agyBinary: string;
  readonly tokenPath: string;
  readonly instanceId: string;
}

export interface AntigravityQuotaServiceShape {
  readonly readCached: Effect.Effect<
    Readonly<Record<string, AntigravityQuotaEntry>>,
    AntigravityQuotaStore.AntigravityQuotaStoreError
  >;
  readonly refreshInstance: (instanceId: string) => Effect.Effect<
    {
      readonly entry: AntigravityQuotaEntry;
      readonly entries: Readonly<Record<string, AntigravityQuotaEntry>>;
    },
    AntigravityQuotaRefreshError | AntigravityQuotaStore.AntigravityQuotaStoreError
  >;
}

export class AntigravityQuotaService extends Context.Service<
  AntigravityQuotaService,
  AntigravityQuotaServiceShape
>()("t3/qingzhou/AntigravityQuotaService") {}

interface RawUsageBucket {
  readonly disabled?: unknown;
  readonly window?: unknown;
  readonly remaining_fraction?: unknown;
  readonly reset_time?: unknown;
}

interface RawUsageGroup {
  readonly name?: unknown;
  readonly buckets?: unknown;
}

interface RawUsageLine {
  readonly status?: unknown;
  readonly command?: {
    readonly name?: unknown;
    readonly data?: {
      readonly groups?: unknown;
    };
  };
}

function normalizeResetTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("1970-01-01")) return null;
  const parsed = DateTime.make(trimmed);
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : null;
}

function normalizePoolId(rawName: string): string {
  const lower = rawName.toLowerCase();
  if (lower.includes("gemini")) return "gemini";
  if (lower.includes("claude")) return "claude";
  return rawName.trim() || "other";
}

export function parseAgyUsageOutput(stdout: string): ReadonlyArray<AntigravityQuotaPool> | null {
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let parsed: RawUsageLine;
    try {
      parsed = JSON.parse(line) as RawUsageLine;
    } catch {
      continue;
    }
    if (parsed.status !== "SUCCESS" || parsed.command?.name !== "usage") {
      continue;
    }
    const groups = parsed.command.data?.groups;
    if (!Array.isArray(groups)) {
      return [];
    }
    const pools: AntigravityQuotaPool[] = [];
    for (const rawGroup of groups as readonly RawUsageGroup[]) {
      const name = typeof rawGroup?.name === "string" ? rawGroup.name.trim() : "";
      const rawBuckets = Array.isArray(rawGroup?.buckets)
        ? (rawGroup.buckets as readonly RawUsageBucket[])
        : [];
      const buckets: AntigravityQuotaBucket[] = [];
      for (const bucket of rawBuckets) {
        if (bucket?.disabled === true) continue;
        if (typeof bucket?.remaining_fraction !== "number") continue;
        if (!Number.isFinite(bucket.remaining_fraction)) continue;
        const windowName = typeof bucket.window === "string" ? bucket.window.trim() : "";
        if (!windowName) continue;
        const remainingPercent = Math.max(
          0,
          Math.min(100, Math.round(bucket.remaining_fraction * 100)),
        );
        buckets.push({
          window: windowName,
          remainingPercent,
          resetsAt: normalizeResetTime(bucket.reset_time),
        });
      }
      buckets.sort(
        (a, b) => (WINDOW_SORT_ORDER[a.window] ?? 9) - (WINDOW_SORT_ORDER[b.window] ?? 9),
      );
      if (buckets.length > 0) {
        pools.push({
          id: normalizePoolId(name),
          name: name || "Antigravity",
          buckets,
        });
      }
    }
    return pools;
  }
  return null;
}

const findAgyBinary = Effect.fn("AntigravityQuotaService.findAgyBinary")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
) {
  const candidates: string[] = [];
  const isWindows = (yield* HostProcess.Platform) === "win32";
  const hostEnv = yield* HostProcess.Environment;
  const homeDir = yield* HostProcess.HomeDirectory;
  const localAppData = hostEnv["LOCALAPPDATA"];
  const userProfile = hostEnv["USERPROFILE"] ?? hostEnv["HOME"] ?? homeDir;

  if (isWindows) {
    if (localAppData) {
      candidates.push(path.join(localAppData, "agy", "bin", "agy.exe"));
    }
    if (userProfile) {
      candidates.push(path.join(userProfile, "AppData", "Local", "agy", "bin", "agy.exe"));
    }
  } else if (userProfile) {
    candidates.push(path.join(userProfile, ".local", "bin", "agy"));
  }

  const rawPath = hostEnv["PATH"] ?? "";
  const delimiter = isWindows ? ";" : ":";
  const names = isWindows ? ["agy.exe", "agy.cmd", "agy"] : ["agy"];
  for (const dir of rawPath.split(delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    for (const name of names) {
      candidates.push(path.join(trimmed, name));
    }
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = isWindows ? candidate.toLowerCase() : candidate;
    if (seen.has(key)) continue;
    seen.add(key);
    const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false));
    if (exists) {
      return candidate;
    }
  }
  return null;
});

const defaultRunAgyUsage = Effect.fn("AntigravityQuotaService.runAgyUsage")(function* (
  input: AntigravityQuotaRunnerInput,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
) {
  const hostEnv = yield* HostProcess.Environment;
  const tmpRoot = yield* fs.makeTempDirectory({ prefix: "qingzhou-agy-quota-" }).pipe(
    Effect.mapError(
      (cause) =>
        new AntigravityQuotaRefreshError({
          reason: "query_failed",
          message: `Could not prepare temporary quota directory: ${String(cause)}`,
        }),
    ),
  );

  return yield* Effect.gen(function* () {
    const cliDir = path.join(tmpRoot, ".gemini", "antigravity-cli");
    yield* fs.makeDirectory(cliDir, { recursive: true });
    yield* fs.copyFile(input.tokenPath, path.join(cliDir, "antigravity-oauth-token"));

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(hostEnv)) {
      if (value !== undefined) {
        env[key] = value;
      }
    }
    env["USERPROFILE"] = tmpRoot;
    env["HOME"] = tmpRoot;
    env["GEMINI_HOME"] = path.join(tmpRoot, ".gemini");
    env["SSH_CONNECTION"] = "127.0.0.1 0 127.0.0.1 0";
    env["AGY_ACP_FORCE_FILE_STORAGE"] = "1";
    env["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true";

    const execution = Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(
            input.agyBinary,
            ["-p", "/usage", "--output-format", "json", "--print-timeout", "20s"],
            {
              env,
              extendEnv: false,
              shell: false,
              stdin: "ignore",
              stdout: "pipe",
              stderr: "pipe",
            },
          ),
        );
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            collectUint8StreamText({ stream: child.stdout, maxBytes: MAX_CLI_OUTPUT_BYTES }),
            collectUint8StreamText({ stream: child.stderr, maxBytes: MAX_CLI_OUTPUT_BYTES }),
            child.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        return {
          stdout: stdout.text,
          stderr: stderr.text,
          exitCode: Number(exitCode),
        } satisfies AntigravityQuotaCliResult;
      }),
    );

    const timed = yield* execution.pipe(Effect.timeoutOption("30 seconds"));
    if (timed._tag === "None") {
      return yield* new AntigravityQuotaRefreshError({
        reason: "timeout",
        message: "Timed out while querying Antigravity quota.",
      });
    }
    return timed.value;
  }).pipe(
    Effect.mapError((cause) =>
      isAntigravityQuotaRefreshError(cause)
        ? cause
        : new AntigravityQuotaRefreshError({
            reason: "query_failed",
            message: `Failed to execute agy /usage: ${String(cause)}`,
          }),
    ),
    Effect.ensuring(fs.remove(tmpRoot, { recursive: true, force: true }).pipe(Effect.ignore)),
  );
});

export interface AntigravityQuotaServiceOptions {
  readonly findBinary?: Effect.Effect<string | null>;
  readonly runAgyUsage?: (
    input: AntigravityQuotaRunnerInput,
  ) => Effect.Effect<AntigravityQuotaCliResult, AntigravityQuotaRefreshError>;
}

export const make = Effect.fn("AntigravityQuotaService.make")(function* (
  options?: AntigravityQuotaServiceOptions,
) {
  const config = yield* ServerConfig.ServerConfig;
  const store = yield* AntigravityQuotaStore.AntigravityQuotaStore;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const instanceLocks = new Map<string, Semaphore.Semaphore>();

  const getInstanceLock = Effect.fn("AntigravityQuotaService.getInstanceLock")(function* (
    instanceId: string,
  ) {
    let sem = instanceLocks.get(instanceId);
    if (!sem) {
      sem = yield* Semaphore.make(1);
      instanceLocks.set(instanceId, sem);
    }
    return sem;
  });

  const refreshInstance: AntigravityQuotaServiceShape["refreshInstance"] = Effect.fn(
    "AntigravityQuotaService.refreshInstance",
  )(function* (rawInstanceId: string) {
    const instanceId = rawInstanceId.trim();
    if (!INSTANCE_ID_PATTERN.test(instanceId)) {
      return yield* new AntigravityQuotaRefreshError({
        reason: "invalid_instance",
        message: "Invalid Antigravity account instance id.",
      });
    }

    const sem = yield* getInstanceLock(instanceId);
    return yield* sem.withPermits(1)(
      Effect.gen(function* () {
        const directories = yield* resolveAntigravityInstanceDirectories(
          config.stateDir,
          ProviderInstanceId.make(instanceId),
        ).pipe(
          Effect.provideService(Digest.Digest, digest),
          Effect.provideService(Path.Path, path),
        );
        const tokenPath = path.join(
          directories.profile,
          "antigravity-acp",
          "antigravity-oauth-token",
        );
        const hasToken = yield* fs.exists(tokenPath).pipe(Effect.orElseSucceed(() => false));
        if (!hasToken) {
          return yield* new AntigravityQuotaRefreshError({
            reason: "not_signed_in",
            message: "Account credentials were not found. Please sign in to this account first.",
          });
        }

        const agyBinary = yield* options?.findBinary ?? findAgyBinary(fs, path);
        if (!agyBinary) {
          return yield* new AntigravityQuotaRefreshError({
            reason: "cli_not_found",
            message: "Official agy CLI was not found on this machine.",
          });
        }

        const cliResult = yield* options?.runAgyUsage
          ? options.runAgyUsage({ agyBinary, tokenPath, instanceId })
          : defaultRunAgyUsage({ agyBinary, tokenPath, instanceId }, fs, path, spawner);

        const pools = parseAgyUsageOutput(cliResult.stdout);
        if (pools === null) {
          const combined = `${cliResult.stderr}\n${cliResult.stdout}`.trim();
          if (/authentication required|not logged in/iu.test(combined)) {
            return yield* new AntigravityQuotaRefreshError({
              reason: "auth_expired",
              message: "Account session expired. Please sign in again.",
            });
          }
          const firstLine =
            combined.split(/\r?\n/u)[0]?.slice(0, 200) || `exit ${cliResult.exitCode}`;
          return yield* new AntigravityQuotaRefreshError({
            reason: "query_failed",
            message: `Could not read Antigravity quota (${firstLine}).`,
          });
        }

        const queriedAt = DateTime.formatIso(yield* DateTime.now);
        const entry: AntigravityQuotaEntry = {
          instanceId,
          queriedAt,
          pools,
        };
        const entries = yield* store.upsert(entry);
        return { entry, entries };
      }),
    );
  });

  return AntigravityQuotaService.of({
    readCached: store.read,
    refreshInstance,
  });
});

export const layer = Layer.effect(AntigravityQuotaService, make()).pipe(
  Layer.provide(AntigravityQuotaStore.layer),
);
