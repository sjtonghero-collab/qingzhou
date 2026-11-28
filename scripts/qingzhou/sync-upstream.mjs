#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const WORKFLOWS_PREFIX = ".github/workflows/";
const TRANSLATION_CATALOG_PATTERN = /^apps\/web\/src\/i18n\/translations\/[^/]+\.json$/;
export const UPSTREAM_SYNC_STATE_REL_PATH = ".qingzhou/upstream-sync.json";
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/i;

/**
 * @param {string} cwd
 * @param {readonly string[]} args
 * @param {{ input?: string; env?: NodeJS.ProcessEnv }} [options]
 */
function runGit(cwd, args, options = {}) {
  return NodeChildProcess.spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: [options.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    ...(options.input !== undefined ? { input: options.input } : {}),
    ...(options.env ? { env: options.env } : {}),
  });
}

/**
 * @param {string} cwd
 * @param {readonly string[]} args
 * @param {{ input?: string; env?: NodeJS.ProcessEnv }} [options]
 */
function runGitOrThrow(cwd, args, options = {}) {
  const result = runGit(cwd, args, options);
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (exit ${result.status}): ${(result.stderr || result.stdout).trim()}`,
    );
  }
  return result.stdout;
}

/**
 * @param {string} pathValue
 */
function isWorkflowPath(pathValue) {
  return pathValue === ".github/workflows" || pathValue.startsWith(WORKFLOWS_PREFIX);
}

/**
 * @param {string} pathValue
 */
function isTranslationCatalogPath(pathValue) {
  return TRANSLATION_CATALOG_PATTERN.test(pathValue);
}

/**
 * @param {string} cwd
 * @param {string} ref
 * @param {string} filePath
 */
function readJsonObjectAtRef(cwd, ref, filePath) {
  const result = runGit(cwd, ["show", `${ref}:${filePath}`]);
  if (result.status !== 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(result.stdout);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return /** @type {Record<string, unknown>} */ (parsed);
  } catch {
    return null;
  }
}

// Key-level 3-way merge for flat i18n JSON catalogs.
function tryThreeWayMergeTranslationJson(cwd, baseSha, oursRef, theirsSha, filePath) {
  const baseObj = readJsonObjectAtRef(cwd, baseSha, filePath);
  const oursObj = readJsonObjectAtRef(cwd, oursRef, filePath);
  const theirsObj = readJsonObjectAtRef(cwd, theirsSha, filePath);
  if (!baseObj || !oursObj || !theirsObj) {
    return null;
  }

  const orderedKeys = [...new Set([...Object.keys(theirsObj), ...Object.keys(oursObj)])];
  /** @type {Record<string, unknown>} */
  const merged = {};

  for (const key of orderedKeys) {
    const hasBase = Object.hasOwn(baseObj, key);
    const hasOurs = Object.hasOwn(oursObj, key);
    const hasTheirs = Object.hasOwn(theirsObj, key);
    const baseVal = hasBase ? JSON.stringify(baseObj[key]) : undefined;
    const oursVal = hasOurs ? JSON.stringify(oursObj[key]) : undefined;
    const theirsVal = hasTheirs ? JSON.stringify(theirsObj[key]) : undefined;

    if (oursVal === theirsVal) {
      if (hasOurs) merged[key] = oursObj[key];
      continue;
    }
    if (oursVal === baseVal) {
      if (hasTheirs) merged[key] = theirsObj[key];
      continue;
    }
    if (theirsVal === baseVal) {
      if (hasOurs) merged[key] = oursObj[key];
      continue;
    }
    // Both sides modified (or one modified and one deleted) the exact same key.
    return null;
  }

  return `${JSON.stringify(merged, null, 2)}\n`;
}

/**
 * @param {string} rawNullDelimited
 */
function parseNullDelimitedPaths(rawNullDelimited) {
  return rawNullDelimited
    .split("\0")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * @param {string} stdout
 * @param {number | null} exitStatus
 */
function parseMergeTreeOutput(stdout, exitStatus) {
  const tokens = stdout.split("\0");
  const treeOid = tokens[0]?.trim() ?? "";
  if (!FULL_SHA_PATTERN.test(treeOid)) {
    throw new Error(`Unexpected git merge-tree output: ${JSON.stringify(stdout.slice(0, 300))}`);
  }

  /** @type {string[]} */
  const conflictedPaths = [];
  if (exitStatus === 1) {
    for (let index = 1; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (!token) {
        break;
      }
      conflictedPaths.push(token);
    }
  }

  return {
    treeOid: treeOid.toLowerCase(),
    conflictedPaths,
  };
}

/**
 * @param {string} [cwd]
 */
export function readUpstreamSyncState(cwd = process.cwd()) {
  const statePath = NodePath.join(cwd, UPSTREAM_SYNC_STATE_REL_PATH);
  if (!NodeFS.existsSync(statePath)) {
    throw new Error(`Missing upstream sync state file: ${UPSTREAM_SYNC_STATE_REL_PATH}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(NodeFS.readFileSync(statePath, "utf8"));
  } catch (error) {
    throw new Error(
      `Invalid JSON in ${UPSTREAM_SYNC_STATE_REL_PATH}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof parsed.upstreamRepo !== "string" ||
    parsed.upstreamRepo.trim().length === 0 ||
    typeof parsed.lastSyncedSha !== "string" ||
    !FULL_SHA_PATTERN.test(parsed.lastSyncedSha.trim())
  ) {
    throw new Error(
      `Invalid ${UPSTREAM_SYNC_STATE_REL_PATH}: expected upstreamRepo and 40-char lastSyncedSha.`,
    );
  }

  return {
    upstreamRepo: parsed.upstreamRepo.trim(),
    lastSyncedSha: parsed.lastSyncedSha.trim().toLowerCase(),
    lastSyncedTag: typeof parsed.lastSyncedTag === "string" ? parsed.lastSyncedTag : "",
    syncedAt: typeof parsed.syncedAt === "string" ? parsed.syncedAt : "",
  };
}

/**
 * @param {string} cwd
 * @param {string} ancestorSha
 * @param {string} descendantRef
 */
function isAncestor(cwd, ancestorSha, descendantRef) {
  return runGit(cwd, ["merge-base", "--is-ancestor", ancestorSha, descendantRef]).status === 0;
}

// Perform a single-parent 3-way merge from lastSyncedSha -> targetRef into HEAD while keeping
// .github/workflows/ byte-for-byte identical to HEAD and advancing .qingzhou/upstream-sync.json.
export function syncUpstream({ cwd = process.cwd(), targetRef, label, commitMessage, now }) {
  if (!targetRef || targetRef.trim().length === 0) {
    throw new Error("targetRef is required.");
  }

  const dirtyStatus = runGitOrThrow(cwd, ["status", "--porcelain"]).trim();
  if (dirtyStatus.length > 0) {
    throw new Error(`Working tree is not clean before upstream sync:\n${dirtyStatus}`);
  }

  const syncState = readUpstreamSyncState(cwd);
  const headSha = runGitOrThrow(cwd, ["rev-parse", "HEAD"]).trim().toLowerCase();
  const lastSyncedSha = runGitOrThrow(cwd, [
    "rev-parse",
    "--verify",
    `${syncState.lastSyncedSha}^{commit}`,
  ])
    .trim()
    .toLowerCase();
  const resolvedSha = runGitOrThrow(cwd, ["rev-parse", "--verify", `${targetRef}^{commit}`])
    .trim()
    .toLowerCase();

  if (
    resolvedSha === lastSyncedSha ||
    isAncestor(cwd, resolvedSha, lastSyncedSha) ||
    isAncestor(cwd, resolvedSha, "HEAD")
  ) {
    return {
      status: "up-to-date",
      targetRef,
      resolvedSha,
      headSha,
      lastSyncedSha,
      conflictFiles: [],
      discardedWorkflowPaths: [],
    };
  }

  const mergeTreeResult = runGit(cwd, [
    "merge-tree",
    "--write-tree",
    "--name-only",
    "-z",
    `--merge-base=${lastSyncedSha}`,
    "HEAD",
    resolvedSha,
  ]);
  if (mergeTreeResult.status !== 0 && mergeTreeResult.status !== 1) {
    throw new Error(
      `git merge-tree failed (exit ${mergeTreeResult.status}): ${(mergeTreeResult.stderr || mergeTreeResult.stdout).trim()}`,
    );
  }

  const { treeOid: mergedTreeOid, conflictedPaths } = parseMergeTreeOutput(
    mergeTreeResult.stdout,
    mergeTreeResult.status,
  );
  const nonWorkflowConflicts = conflictedPaths.filter((filePath) => !isWorkflowPath(filePath));
  /** @type {Map<string, string>} */
  const autoMergedFiles = new Map();
  /** @type {string[]} */
  const unresolvedConflicts = [];

  for (const filePath of new Set(nonWorkflowConflicts)) {
    if (isTranslationCatalogPath(filePath)) {
      const mergedJson = tryThreeWayMergeTranslationJson(
        cwd,
        lastSyncedSha,
        "HEAD",
        resolvedSha,
        filePath,
      );
      if (mergedJson !== null) {
        autoMergedFiles.set(filePath, mergedJson);
        continue;
      }
    }
    unresolvedConflicts.push(filePath);
  }

  if (unresolvedConflicts.length > 0) {
    return {
      status: "conflict",
      targetRef,
      resolvedSha,
      headSha,
      lastSyncedSha,
      conflictFiles: unresolvedConflicts.toSorted(),
      discardedWorkflowPaths: [],
    };
  }

  const workflowConflicts = conflictedPaths.filter((filePath) => isWorkflowPath(filePath));
  const mergedWorkflowDiff = parseNullDelimitedPaths(
    runGitOrThrow(cwd, [
      "diff-tree",
      "-r",
      "--name-only",
      "-z",
      "HEAD",
      mergedTreeOid,
      "--",
      ".github/workflows",
    ]),
  );
  const discardedWorkflowPaths = [
    ...new Set([...mergedWorkflowDiff, ...workflowConflicts]),
  ].toSorted();

  const nextTag = label && label.trim().length > 0 ? label.trim() : "";
  const syncedAtDate = now !== undefined ? new Date(now) : new Date();
  if (Number.isNaN(syncedAtDate.getTime())) {
    throw new Error(`Invalid syncedAt timestamp: ${String(now)}`);
  }
  const nextSyncStateContent = `${JSON.stringify(
    {
      upstreamRepo: syncState.upstreamRepo,
      lastSyncedSha: resolvedSha,
      lastSyncedTag: nextTag,
      syncedAt: syncedAtDate.toISOString().replace(/\.\d{3}Z$/, "Z"),
    },
    null,
    2,
  )}\n`;

  const tempIndexDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "qingzhou-sync-index-"));
  let finalTreeOid = "";
  try {
    const tempIndexEnv = {
      ...process.env,
      GIT_INDEX_FILE: NodePath.join(tempIndexDir, "index"),
    };

    runGitOrThrow(cwd, ["read-tree", mergedTreeOid], { env: tempIndexEnv });
    runGitOrThrow(cwd, ["rm", "-r", "--cached", "--ignore-unmatch", "--", ".github/workflows"], {
      env: tempIndexEnv,
    });

    const headWorkflowsTreeResult = runGit(cwd, [
      "rev-parse",
      "--verify",
      "-q",
      "HEAD:.github/workflows",
    ]);
    if (headWorkflowsTreeResult.status === 0) {
      const headWorkflowsTree = headWorkflowsTreeResult.stdout.trim();
      runGitOrThrow(cwd, ["read-tree", "--prefix=.github/workflows/", headWorkflowsTree], {
        env: tempIndexEnv,
      });
    }

    for (const [filePath, content] of autoMergedFiles.entries()) {
      const blobOid = runGitOrThrow(cwd, ["hash-object", "-w", "--stdin"], {
        input: content,
      }).trim();
      runGitOrThrow(
        cwd,
        ["update-index", "--add", "--cacheinfo", `100644,${blobOid},${filePath}`],
        { env: tempIndexEnv },
      );
    }

    const syncStateBlobOid = runGitOrThrow(cwd, ["hash-object", "-w", "--stdin"], {
      input: nextSyncStateContent,
    }).trim();
    runGitOrThrow(
      cwd,
      [
        "update-index",
        "--add",
        "--cacheinfo",
        `100644,${syncStateBlobOid},${UPSTREAM_SYNC_STATE_REL_PATH}`,
      ],
      { env: tempIndexEnv },
    );

    finalTreeOid = runGitOrThrow(cwd, ["write-tree"], { env: tempIndexEnv }).trim();
  } finally {
    NodeFS.rmSync(tempIndexDir, { recursive: true, force: true });
  }

  const remainingWorkflowTreeDiff = runGitOrThrow(cwd, [
    "diff-tree",
    "-r",
    "--name-only",
    "HEAD",
    finalTreeOid,
    "--",
    ".github/workflows",
  ]).trim();
  if (remainingWorkflowTreeDiff.length > 0) {
    throw new Error(
      `Safety check failed: final tree still differs in .github/workflows:\n${remainingWorkflowTreeDiff}`,
    );
  }

  const summaryLabel = nextTag.length > 0 ? nextTag : resolvedSha.slice(0, 12);
  const message = commitMessage ?? `chore(qingzhou): sync upstream ${summaryLabel}`;
  const commitSha = runGitOrThrow(cwd, ["commit-tree", finalTreeOid, "-p", headSha, "-m", message])
    .trim()
    .toLowerCase();

  runGitOrThrow(cwd, ["reset", "--hard", commitSha]);

  const parentTokens = runGitOrThrow(cwd, ["rev-list", "--parents", "-n", "1", "HEAD"])
    .trim()
    .split(/\s+/);
  if (parentTokens.length !== 2 || parentTokens[0] !== commitSha || parentTokens[1] !== headSha) {
    throw new Error(
      `Safety check failed: expected single-parent sync commit (${commitSha} -> ${headSha}), got ${parentTokens.join(" ")}`,
    );
  }

  const commitWorkflowDiff = runGitOrThrow(cwd, [
    "diff",
    "--name-only",
    "HEAD~1",
    "HEAD",
    "--",
    ".github/workflows",
  ]).trim();
  if (commitWorkflowDiff.length > 0) {
    throw new Error(
      `Safety check failed: sync commit modified .github/workflows:\n${commitWorkflowDiff}`,
    );
  }

  return {
    status: "merged",
    targetRef,
    resolvedSha,
    headSha,
    lastSyncedSha: resolvedSha,
    commitSha,
    conflictFiles: [],
    discardedWorkflowPaths,
  };
}

/**
 * @param {string} outputPath
 * @param {Record<string, string>} entries
 */
function appendGithubOutput(outputPath, entries) {
  const lines = Object.entries(entries).map(([key, value]) => `${key}=${value}\n`);
  NodeFS.appendFileSync(outputPath, lines.join(""), "utf8");
}

function runCli() {
  const { values } = NodeUtil.parseArgs({
    options: {
      target: { type: "string" },
      cwd: { type: "string", default: process.cwd() },
      label: { type: "string" },
      message: { type: "string" },
      "json-out": { type: "string" },
      "github-output": { type: "boolean", default: false },
    },
  });

  if (!values.target) {
    throw new Error("Missing required --target <ref> argument.");
  }

  const result = syncUpstream({
    cwd: values.cwd,
    targetRef: values.target,
    label: values.label,
    commitMessage: values.message,
  });

  const serialized = `${JSON.stringify(result, null, 2)}\n`;
  if (values["json-out"]) {
    NodeFS.mkdirSync(NodePath.dirname(values["json-out"]), { recursive: true });
    NodeFS.writeFileSync(values["json-out"], serialized, "utf8");
  }

  if (values["github-output"]) {
    const githubOutputPath = process.env.GITHUB_OUTPUT;
    if (!githubOutputPath) {
      throw new Error("--github-output was requested, but GITHUB_OUTPUT is not set.");
    }
    appendGithubOutput(githubOutputPath, {
      status: result.status,
      commit_sha: result.commitSha ?? result.headSha,
      resolved_sha: result.resolvedSha,
      conflict_files: result.conflictFiles.join(","),
    });
  }

  process.stdout.write(serialized);
  if (result.status === "conflict") {
    process.exitCode = 2;
  }
}

const isMainEntry =
  process.argv[1] !== undefined &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMainEntry) {
  try {
    runCli();
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
