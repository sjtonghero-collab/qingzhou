// @effect-diagnostics nodeBuiltinImport:off -- Integration tests verify watermark ancestry against temp git repos.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  decideUpstreamSync,
  evaluateRepoUpstreamSync,
  fetchUpstreamReleaseState,
  isCommitSynced,
  isInDailySyncWindow,
} from "./check-upstream-release.mjs";
import { UPSTREAM_SYNC_STATE_REL_PATH } from "./sync-upstream.mjs";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Qingzhou Test",
      GIT_AUTHOR_EMAIL: "qingzhou-test@example.com",
      GIT_COMMITTER_NAME: "Qingzhou Test",
      GIT_COMMITTER_EMAIL: "qingzhou-test@example.com",
    },
  }).trim();
}

function writeText(root: string, relativePath: string, contents: string): void {
  const filePath = NodePath.join(root, relativePath);
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, contents, "utf8");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("isInDailySyncWindow", () => {
  it("matches Beijing 05:00-06:59 (UTC 21:00-22:59) and excludes adjacent hours", () => {
    expect(isInDailySyncWindow("2026-11-28T20:59:59Z")).toBe(false);
    expect(isInDailySyncWindow("2026-11-28T21:00:00Z")).toBe(true);
    expect(isInDailySyncWindow("2026-11-28T21:17:00Z")).toBe(true);
    expect(isInDailySyncWindow("2026-11-28T22:59:59Z")).toBe(true);
    expect(isInDailySyncWindow("2026-11-28T23:00:00Z")).toBe(false);
    expect(isInDailySyncWindow("2026-11-28T05:00:00Z")).toBe(false);
  });
});

describe("decideUpstreamSync", () => {
  const stableRelease = {
    tag: "v0.1.14",
    sha: "1111111111111111111111111111111111111111",
    publishedAt: "2026-11-28T08:00:00Z",
  };
  const nightlyRelease = {
    tag: "v0.1.15-nightly.20261128.42",
    sha: "2222222222222222222222222222222222222222",
    publishedAt: "2026-11-28T10:00:00Z",
  };

  it("triggers urgent sync when upstream published a new stable release with commits not in main", () => {
    const decision = decideUpstreamSync({
      latestStable: stableRelease,
      latestNightly: nightlyRelease,
      isStableMerged: false,
      isNightlyMerged: false,
      now: "2026-11-28T10:17:00Z",
    });

    expect(decision).toMatchObject({
      shouldSync: true,
      reason: "urgent-stable",
      targetRef: stableRelease.sha,
      targetTag: stableRelease.tag,
      stableTag: stableRelease.tag,
      stableSha: stableRelease.sha,
    });
  });

  it("advances urgent sync to latest nightly when nightly already contains the new stable commit", () => {
    const decision = decideUpstreamSync({
      latestStable: stableRelease,
      latestNightly: nightlyRelease,
      isStableMerged: false,
      isNightlyMerged: false,
      isStableContainedInNightly: true,
      now: "2026-11-28T10:17:00Z",
    });

    expect(decision).toMatchObject({
      shouldSync: true,
      reason: "urgent-stable",
      targetRef: nightlyRelease.sha,
      targetTag: nightlyRelease.tag,
      stableTag: stableRelease.tag,
    });
  });

  it("skips urgent sync when upstream stable release commit is already an ancestor of main", () => {
    const decision = decideUpstreamSync({
      latestStable: stableRelease,
      latestNightly: nightlyRelease,
      isStableMerged: true,
      isNightlyMerged: true,
      now: "2026-11-28T10:17:00Z",
    });

    expect(decision).toMatchObject({
      shouldSync: false,
      reason: "up-to-date",
      targetRef: null,
    });
  });

  it("triggers daily sync in 05:00 CST window when upstream nightly advanced", () => {
    const decision = decideUpstreamSync({
      latestStable: stableRelease,
      latestNightly: nightlyRelease,
      isStableMerged: true,
      isNightlyMerged: false,
      now: "2026-11-28T21:17:00Z",
    });

    expect(decision).toMatchObject({
      shouldSync: true,
      reason: "daily-nightly",
      targetRef: nightlyRelease.sha,
      targetTag: nightlyRelease.tag,
      nightlyTag: nightlyRelease.tag,
      nightlySha: nightlyRelease.sha,
    });
  });

  it("skips outside daily window when only nightly advanced", () => {
    const decision = decideUpstreamSync({
      latestStable: stableRelease,
      latestNightly: nightlyRelease,
      isStableMerged: true,
      isNightlyMerged: false,
      now: "2026-11-28T13:17:00Z",
    });

    expect(decision).toMatchObject({
      shouldSync: false,
      reason: "outside-daily-window",
      targetRef: null,
    });
  });

  it("triggers sync outside daily window when forceNightly is enabled and nightly advanced", () => {
    const decision = decideUpstreamSync({
      latestStable: stableRelease,
      latestNightly: nightlyRelease,
      isStableMerged: true,
      isNightlyMerged: false,
      forceNightly: true,
      now: "2026-11-28T13:17:00Z",
    });

    expect(decision).toMatchObject({
      shouldSync: true,
      reason: "manual-nightly",
      targetRef: nightlyRelease.sha,
      targetTag: nightlyRelease.tag,
    });
  });
});

describe("evaluateRepoUpstreamSync (watermark-based ancestry)", () => {
  it("triggers urgent-stable, daily-nightly, outside-daily-window, and up-to-date using .qingzhou/upstream-sync.json", () => {
    const repoDir = createTempDir("qingzhou-check-watermark-");
    git(repoDir, ["init", "--initial-branch=main"]);
    git(repoDir, ["config", "core.autocrlf", "false"]);
    git(repoDir, ["config", "user.name", "Qingzhou Test"]);
    git(repoDir, ["config", "user.email", "qingzhou-test@example.com"]);

    // Upstream commit history: stable1 -> syncedNightly1 -> stable2 -> nightly2
    writeText(repoDir, "app.txt", "c0\n");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "upstream: stable1"]);
    const stable1 = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["branch", "upstream-main"]);
    git(repoDir, ["checkout", "upstream-main"]);
    writeText(repoDir, "app.txt", "c1\n");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "upstream: nightly1"]);
    const syncedNightly1 = git(repoDir, ["rev-parse", "HEAD"]);

    writeText(repoDir, "app.txt", "c2\n");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "upstream: stable2"]);
    const stable2 = git(repoDir, ["rev-parse", "HEAD"]);

    writeText(repoDir, "app.txt", "c3\n");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "upstream: nightly2"]);
    const nightly2 = git(repoDir, ["rev-parse", "HEAD"]);

    // On Qingzhou main (single-parent history, syncedNightly1 is NOT an ancestor of HEAD),
    // watermark records syncedNightly1.
    git(repoDir, ["checkout", "main"]);
    writeText(
      repoDir,
      UPSTREAM_SYNC_STATE_REL_PATH,
      `${JSON.stringify(
        {
          upstreamRepo: "pingdotgg/t3code",
          lastSyncedSha: syncedNightly1,
          lastSyncedTag: "v0.1.14-nightly.20261128.1",
          syncedAt: "2026-11-28T05:00:00Z",
        },
        null,
        2,
      )}\n`,
    );
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "chore(qingzhou): single-parent sync to nightly1"]);

    // Exact match and ancestor of lastSyncedSha are recognized as synced.
    expect(isCommitSynced(syncedNightly1, syncedNightly1, { cwd: repoDir })).toBe(true);
    expect(isCommitSynced(stable1, syncedNightly1, { cwd: repoDir })).toBe(true);
    expect(isCommitSynced(stable2, syncedNightly1, { cwd: repoDir })).toBe(false);

    // 1. Both stable1 and syncedNightly1 are already covered -> skip (up-to-date).
    expect(
      evaluateRepoUpstreamSync({
        cwd: repoDir,
        latestStable: { tag: "v0.1.13", sha: stable1 },
        latestNightly: { tag: "v0.1.14-nightly.20261128.1", sha: syncedNightly1 },
        now: "2026-11-28T21:17:00Z",
      }),
    ).toMatchObject({ shouldSync: false, reason: "up-to-date" });

    // 2. Only nightly advanced beyond watermark (stable1 already synced):
    //    - outside daily window -> skip
    //    - inside daily window -> daily-nightly
    expect(
      evaluateRepoUpstreamSync({
        cwd: repoDir,
        latestStable: { tag: "v0.1.13", sha: stable1 },
        latestNightly: { tag: "v0.1.15-nightly.20261129.2", sha: nightly2 },
        now: "2026-11-29T10:17:00Z",
      }),
    ).toMatchObject({ shouldSync: false, reason: "outside-daily-window" });

    expect(
      evaluateRepoUpstreamSync({
        cwd: repoDir,
        latestStable: { tag: "v0.1.13", sha: stable1 },
        latestNightly: { tag: "v0.1.15-nightly.20261129.2", sha: nightly2 },
        now: "2026-11-29T21:17:00Z",
      }),
    ).toMatchObject({
      shouldSync: true,
      reason: "daily-nightly",
      targetRef: nightly2,
      targetTag: "v0.1.15-nightly.20261129.2",
    });

    // 3. New stable2 published beyond watermark (and contained in nightly2) -> urgent-stable even outside daily window.
    expect(
      evaluateRepoUpstreamSync({
        cwd: repoDir,
        latestStable: { tag: "v0.1.14", sha: stable2 },
        latestNightly: { tag: "v0.1.15-nightly.20261129.2", sha: nightly2 },
        now: "2026-11-29T10:17:00Z",
      }),
    ).toMatchObject({
      shouldSync: true,
      reason: "urgent-stable",
      targetRef: nightly2,
      targetTag: "v0.1.15-nightly.20261129.2",
    });
  });
});

describe("fetchUpstreamReleaseState", () => {
  it("queries per_page=100, picks newest non-draft stable and nightly releases, and resolves their commit SHAs", async () => {
    const requestedUrls: string[] = [];
    const releases = [
      { tag_name: "v0.1.15-preview.20261128.99", draft: false, prerelease: true },
      { tag_name: "v0.1.15-nightly.20261128.43", draft: true, prerelease: true },
      {
        tag_name: "v0.1.15-nightly.20261128.42",
        draft: false,
        prerelease: true,
        published_at: "2026-11-28T09:00:00Z",
      },
      {
        tag_name: "v0.1.14",
        draft: false,
        prerelease: false,
        published_at: "2026-11-27T20:00:00Z",
      },
      {
        tag_name: "v0.1.13",
        draft: false,
        prerelease: false,
        published_at: "2026-11-20T20:00:00Z",
      },
    ];
    const commitsByTag: Record<string, string> = {
      "v0.1.14": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "v0.1.15-nightly.20261128.42": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    };

    const fetchImpl = async (url: string) => {
      requestedUrls.push(url);
      if (url.includes("/releases?")) {
        return new Response(JSON.stringify(releases), { status: 200 });
      }
      const match = /\/commits\/([^?]+)$/.exec(url);
      if (match) {
        const tag = decodeURIComponent(match[1]!);
        const sha = commitsByTag[tag];
        if (sha) {
          return new Response(JSON.stringify({ sha }), { status: 200 });
        }
      }
      return new Response("Not Found", { status: 404 });
    };

    const state = await fetchUpstreamReleaseState({
      upstreamRepo: "pingdotgg/t3code",
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(requestedUrls[0]).toBe(
      "https://api.github.com/repos/pingdotgg/t3code/releases?per_page=100",
    );
    expect(state).toEqual({
      latestStable: {
        tag: "v0.1.14",
        sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        publishedAt: "2026-11-27T20:00:00Z",
      },
      latestNightly: {
        tag: "v0.1.15-nightly.20261128.42",
        sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        publishedAt: "2026-11-28T09:00:00Z",
      },
    });
  });
});
