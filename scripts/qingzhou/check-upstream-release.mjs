#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { readUpstreamSyncState } from "./sync-upstream.mjs";

const DEFAULT_UPSTREAM_REPO = "pingdotgg/t3code";

/**
 * Beijing time (CST, UTC+8) 05:00-06:59 corresponds to UTC 21:00-22:59.
 * @param {Date | string | number} now
 */
export function isInDailySyncWindow(now) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid timestamp for daily sync window check: ${String(now)}`);
  }
  const utcHour = date.getUTCHours();
  return utcHour === 21 || utcHour === 22;
}

// Decide whether Qingzhou should sync upstream now (urgent stable > daily nightly > skip).
export function decideUpstreamSync(input) {
  const latestStable = input.latestStable ?? null;
  const latestNightly = input.latestNightly ?? null;
  const upstreamMainSha = input.upstreamMainSha ?? null;

  const baseMeta = {
    stableTag: latestStable?.tag ?? null,
    stableSha: latestStable?.sha ?? null,
    nightlyTag: latestNightly?.tag ?? null,
    nightlySha: latestNightly?.sha ?? null,
  };

  if (latestStable?.sha && !input.isStableMerged) {
    const preferNightly = Boolean(latestNightly?.sha && input.isStableContainedInNightly);
    return {
      shouldSync: true,
      reason: "urgent-stable",
      targetRef: preferNightly ? latestNightly.sha : latestStable.sha,
      targetTag: preferNightly ? latestNightly.tag : latestStable.tag,
      ...baseMeta,
    };
  }

  const nightlyTargetSha = latestNightly?.sha ?? upstreamMainSha;
  const nightlyTargetTag = latestNightly?.tag ?? (upstreamMainSha ? "main" : null);

  if (!nightlyTargetSha || input.isNightlyMerged) {
    return {
      shouldSync: false,
      reason: "up-to-date",
      targetRef: null,
      targetTag: null,
      ...baseMeta,
    };
  }

  if (input.forceNightly) {
    return {
      shouldSync: true,
      reason: "manual-nightly",
      targetRef: nightlyTargetSha,
      targetTag: nightlyTargetTag,
      ...baseMeta,
    };
  }

  if (isInDailySyncWindow(input.now)) {
    return {
      shouldSync: true,
      reason: "daily-nightly",
      targetRef: nightlyTargetSha,
      targetTag: nightlyTargetTag,
      ...baseMeta,
    };
  }

  return {
    shouldSync: false,
    reason: "outside-daily-window",
    targetRef: null,
    targetTag: null,
    ...baseMeta,
  };
}

/**
 * @param {string} url
 * @param {{ token?: string | undefined; fetchImpl: typeof fetch }} options
 */
async function githubGetJson(url, { token, fetchImpl }) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "qingzhou-upstream-sync",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const response = await fetchImpl(url, { headers });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `GitHub API request failed (${response.status} ${response.statusText}) for ${url}: ${body.slice(0, 300)}`,
    );
  }
  return response.json();
}

/**
 * @param {string} upstreamRepo
 * @param {string} ref
 * @param {{ token?: string | undefined; fetchImpl: typeof fetch }} options
 */
async function resolveUpstreamCommitSha(upstreamRepo, ref, options) {
  const data = await githubGetJson(
    `https://api.github.com/repos/${upstreamRepo}/commits/${encodeURIComponent(ref)}`,
    options,
  );
  if (!data || typeof data.sha !== "string" || !/^[0-9a-f]{40}$/i.test(data.sha)) {
    throw new Error(`Could not resolve commit SHA for ${upstreamRepo}@${ref}`);
  }
  return data.sha.toLowerCase();
}

// Fetch the newest non-draft stable and nightly releases from upstream GitHub.
export async function fetchUpstreamReleaseState({
  upstreamRepo = DEFAULT_UPSTREAM_REPO,
  token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined,
  fetchImpl = globalThis.fetch,
} = {}) {
  const releases = await githubGetJson(
    `https://api.github.com/repos/${upstreamRepo}/releases?per_page=100`,
    { token, fetchImpl },
  );
  if (!Array.isArray(releases)) {
    throw new Error(`Unexpected releases payload from GitHub for ${upstreamRepo}`);
  }

  const published = releases.filter(
    (release) =>
      release &&
      release.draft !== true &&
      typeof release.tag_name === "string" &&
      release.tag_name.length > 0,
  );

  const stableRelease = published.find((release) => release.prerelease === false) ?? null;
  const nightlyRelease =
    published.find(
      (release) => release.prerelease === true && /-nightly\.\d{8}\.\d+$/.test(release.tag_name),
    ) ??
    published.find(
      (release) => release.prerelease === true && release.tag_name.includes("-nightly."),
    ) ??
    null;

  const [stableSha, nightlySha] = await Promise.all([
    stableRelease
      ? resolveUpstreamCommitSha(upstreamRepo, stableRelease.tag_name, { token, fetchImpl })
      : Promise.resolve(null),
    nightlyRelease
      ? resolveUpstreamCommitSha(upstreamRepo, nightlyRelease.tag_name, { token, fetchImpl })
      : Promise.resolve(null),
  ]);

  return {
    latestStable:
      stableRelease && stableSha
        ? {
            tag: stableRelease.tag_name,
            sha: stableSha,
            publishedAt: stableRelease.published_at ?? null,
          }
        : null,
    latestNightly:
      nightlyRelease && nightlySha
        ? {
            tag: nightlyRelease.tag_name,
            sha: nightlySha,
            publishedAt: nightlyRelease.published_at ?? null,
          }
        : null,
  };
}

/**
 * @param {string} commitSha
 * @param {string} [ref]
 * @param {{ cwd?: string }} [options]
 */
export function isCommitAncestor(commitSha, ref = "HEAD", { cwd = process.cwd() } = {}) {
  const result = NodeChildProcess.spawnSync(
    "git",
    ["merge-base", "--is-ancestor", commitSha, ref],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return result.status === 0;
}

/**
 * @param {string | null | undefined} candidateSha
 * @param {string} lastSyncedSha
 * @param {{ cwd?: string }} [options]
 */
export function isCommitSynced(candidateSha, lastSyncedSha, { cwd = process.cwd() } = {}) {
  if (!candidateSha) {
    return true;
  }
  const normalizedCandidate = candidateSha.trim().toLowerCase();
  const normalizedSynced = lastSyncedSha.trim().toLowerCase();
  if (normalizedCandidate === normalizedSynced) {
    return true;
  }
  return isCommitAncestor(normalizedCandidate, normalizedSynced, { cwd });
}

/**
 * @param {string} commitSha
 * @param {string} cwd
 */
function hasLocalCommit(commitSha, cwd) {
  return (
    NodeChildProcess.spawnSync("git", ["cat-file", "-e", `${commitSha}^{commit}`], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).status === 0
  );
}

/**
 * @param {string} upstreamRepo
 * @param {readonly (string | null | undefined)[]} shas
 * @param {string} cwd
 */
function fetchUpstreamCommits(upstreamRepo, shas, cwd) {
  const uniqueShas = [...new Set(shas.filter((sha) => typeof sha === "string" && sha.length > 0))];
  const missingShas = uniqueShas.filter((sha) => !hasLocalCommit(sha, cwd));
  if (missingShas.length === 0) return;

  const remoteUrl = `https://github.com/${upstreamRepo}.git`;
  const result = NodeChildProcess.spawnSync(
    "git",
    ["fetch", "--no-tags", "--filter=blob:none", remoteUrl, ...missingShas],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `Failed to fetch upstream commits (${missingShas.join(", ")}) from ${remoteUrl}: ${(result.stderr || result.stdout).trim()}`,
    );
  }
}

// Evaluate upstream sync decision against the repository's .qingzhou/upstream-sync.json watermark.
export function evaluateRepoUpstreamSync({
  cwd = process.cwd(),
  latestStable = null,
  latestNightly = null,
  upstreamMainSha = null,
  forceNightly = false,
  now,
}) {
  const syncState = readUpstreamSyncState(cwd);
  const stableSha = latestStable?.sha ?? null;
  const nightlySha = latestNightly?.sha ?? upstreamMainSha ?? null;

  const isStableMerged = isCommitSynced(stableSha, syncState.lastSyncedSha, { cwd });
  const isNightlyMerged = isCommitSynced(nightlySha, syncState.lastSyncedSha, { cwd });
  const isStableContainedInNightly = Boolean(
    stableSha && !isStableMerged && nightlySha && isCommitSynced(stableSha, nightlySha, { cwd }),
  );

  return decideUpstreamSync({
    latestStable,
    latestNightly,
    upstreamMainSha,
    isStableMerged,
    isNightlyMerged,
    isStableContainedInNightly,
    forceNightly,
    now,
  });
}

/**
 * @param {string} outputPath
 * @param {Record<string, string>} entries
 */
function appendGithubOutput(outputPath, entries) {
  const lines = Object.entries(entries).map(([key, value]) => `${key}=${value}\n`);
  NodeFS.appendFileSync(outputPath, lines.join(""), "utf8");
}

async function runCli() {
  const { values } = NodeUtil.parseArgs({
    options: {
      repo: { type: "string" },
      cwd: { type: "string", default: process.cwd() },
      now: { type: "string" },
      "force-nightly": { type: "boolean", default: false },
      "fetch-upstream": { type: "boolean", default: false },
      "github-output": { type: "boolean", default: false },
    },
  });

  const syncState = readUpstreamSyncState(values.cwd);
  const upstreamRepo = values.repo ?? syncState.upstreamRepo ?? DEFAULT_UPSTREAM_REPO;
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined;
  const releaseState = await fetchUpstreamReleaseState({
    upstreamRepo,
    token,
  });

  let upstreamMainSha = null;
  if (!releaseState.latestNightly) {
    upstreamMainSha = await resolveUpstreamCommitSha(upstreamRepo, "main", {
      token,
      fetchImpl: globalThis.fetch,
    });
  }

  const stableSha = releaseState.latestStable?.sha ?? null;
  const nightlySha = releaseState.latestNightly?.sha ?? upstreamMainSha;

  if (values["fetch-upstream"]) {
    fetchUpstreamCommits(
      upstreamRepo,
      [syncState.lastSyncedSha, stableSha, nightlySha],
      values.cwd,
    );
  }

  const decision = evaluateRepoUpstreamSync({
    cwd: values.cwd,
    latestStable: releaseState.latestStable,
    latestNightly: releaseState.latestNightly,
    upstreamMainSha,
    forceNightly: values["force-nightly"],
    now: values.now ?? new Date().toISOString(),
  });

  if (values["github-output"]) {
    const githubOutputPath = process.env.GITHUB_OUTPUT;
    if (!githubOutputPath) {
      throw new Error("--github-output was requested, but GITHUB_OUTPUT is not set.");
    }
    appendGithubOutput(githubOutputPath, {
      should_sync: String(decision.shouldSync),
      reason: decision.reason,
      target_ref: decision.targetRef ?? "",
      target_tag: decision.targetTag ?? "",
      stable_tag: decision.stableTag ?? "",
      nightly_tag: decision.nightlyTag ?? "",
    });
  }

  process.stdout.write(`${JSON.stringify(decision, null, 2)}\n`);
}

const isMainEntry =
  process.argv[1] !== undefined &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMainEntry) {
  runCli().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
