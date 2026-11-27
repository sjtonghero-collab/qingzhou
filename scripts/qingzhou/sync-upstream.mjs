#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const WORKFLOWS_PREFIX = ".github/workflows/";

/**
 * @param {string} cwd
 * @param {readonly string[]} args
 */
function runGit(cwd, args) {
  return NodeChildProcess.spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * @param {string} cwd
 * @param {readonly string[]} args
 */
function runGitOrThrow(cwd, args) {
  const result = runGit(cwd, args);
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
 * @param {string} rawNullDelimited
 */
function parseNullDelimitedPaths(rawNullDelimited) {
  return rawNullDelimited
    .split("\0")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * @param {string} cwd
 */
function abortMergeQuietly(cwd) {
  runGit(cwd, ["merge", "--abort"]);
}

// Merge targetRef into HEAD while keeping .github/workflows/ byte-for-byte identical to HEAD.
export function syncUpstream({ cwd = process.cwd(), targetRef, label, commitMessage }) {
  if (!targetRef || targetRef.trim().length === 0) {
    throw new Error("targetRef is required.");
  }

  const dirtyStatus = runGitOrThrow(cwd, ["status", "--porcelain"]).trim();
  if (dirtyStatus.length > 0) {
    throw new Error(`Working tree is not clean before upstream sync:\n${dirtyStatus}`);
  }

  const headSha = runGitOrThrow(cwd, ["rev-parse", "HEAD"]).trim();
  const resolvedSha = runGitOrThrow(cwd, ["rev-parse", "--verify", `${targetRef}^{commit}`]).trim();

  if (runGit(cwd, ["merge-base", "--is-ancestor", resolvedSha, "HEAD"]).status === 0) {
    return {
      status: "up-to-date",
      targetRef,
      resolvedSha,
      headSha,
      conflictFiles: [],
      discardedWorkflowPaths: [],
    };
  }

  const headHasWorkflows =
    runGitOrThrow(cwd, ["ls-tree", "-r", "--name-only", "HEAD", "--", ".github/workflows"]).trim()
      .length > 0;

  const mergeResult = runGit(cwd, ["merge", "--no-commit", "--no-ff", resolvedSha]);
  const hasMergeHead = runGit(cwd, ["rev-parse", "--verify", "-q", "MERGE_HEAD"]).status === 0;

  if (mergeResult.status !== 0 && !hasMergeHead) {
    throw new Error(
      `git merge failed without starting a merge state: ${(mergeResult.stderr || mergeResult.stdout).trim()}`,
    );
  }

  const conflictedPaths = parseNullDelimitedPaths(
    runGitOrThrow(cwd, ["diff", "--name-only", "--diff-filter=U", "-z"]),
  );
  const nonWorkflowConflicts = conflictedPaths.filter((filePath) => !isWorkflowPath(filePath));

  if (nonWorkflowConflicts.length > 0) {
    abortMergeQuietly(cwd);
    return {
      status: "conflict",
      targetRef,
      resolvedSha,
      headSha,
      conflictFiles: [...new Set(nonWorkflowConflicts)].toSorted(),
      discardedWorkflowPaths: [],
    };
  }

  const stagedWorkflowDiff = parseNullDelimitedPaths(
    runGitOrThrow(cwd, ["diff", "--cached", "--name-only", "-z", "--", ".github/workflows"]),
  );
  const workflowConflicts = conflictedPaths.filter((filePath) => isWorkflowPath(filePath));
  const discardedWorkflowPaths = [
    ...new Set([...stagedWorkflowDiff, ...workflowConflicts]),
  ].toSorted();

  // Force `.github/workflows` back to pre-merge HEAD so upstream additions, edits,
  // deletions, and modify/delete conflicts never enter the merge commit.
  runGitOrThrow(cwd, ["rm", "-rf", "--ignore-unmatch", "--", ".github/workflows"]);
  NodeFS.rmSync(NodePath.join(cwd, ".github", "workflows"), { recursive: true, force: true });
  if (headHasWorkflows) {
    runGitOrThrow(cwd, ["checkout", "HEAD", "--", ".github/workflows"]);
  }

  const remainingConflicts = parseNullDelimitedPaths(
    runGitOrThrow(cwd, ["diff", "--name-only", "--diff-filter=U", "-z"]),
  );
  if (remainingConflicts.length > 0) {
    abortMergeQuietly(cwd);
    return {
      status: "conflict",
      targetRef,
      resolvedSha,
      headSha,
      conflictFiles: [...new Set(remainingConflicts)].toSorted(),
      discardedWorkflowPaths: [],
    };
  }

  const remainingWorkflowCachedDiff = runGitOrThrow(cwd, [
    "diff",
    "--cached",
    "--name-only",
    "--",
    ".github/workflows",
  ]).trim();
  const remainingWorkflowStatus = runGitOrThrow(cwd, [
    "status",
    "--porcelain",
    "--",
    ".github/workflows",
  ]).trim();

  if (remainingWorkflowCachedDiff.length > 0 || remainingWorkflowStatus.length > 0) {
    abortMergeQuietly(cwd);
    throw new Error(
      `Safety check failed: .github/workflows still has staged or working-tree changes after restore.\ncached:\n${remainingWorkflowCachedDiff}\nstatus:\n${remainingWorkflowStatus}`,
    );
  }

  const summaryLabel = label && label.trim().length > 0 ? label.trim() : resolvedSha.slice(0, 12);
  const message = commitMessage ?? `chore(qingzhou): sync upstream ${summaryLabel}`;
  runGitOrThrow(cwd, ["commit", "--no-verify", "-m", message]);

  const commitSha = runGitOrThrow(cwd, ["rev-parse", "HEAD"]).trim();
  return {
    status: "merged",
    targetRef,
    resolvedSha,
    headSha,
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
