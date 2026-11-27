import { describe, expect, it } from "vite-plus/test";

import {
  decideUpstreamSync,
  fetchUpstreamReleaseState,
  isInDailySyncWindow,
} from "./check-upstream-release.mjs";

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

describe("fetchUpstreamReleaseState", () => {
  it("picks newest non-draft stable and nightly releases and resolves their commit SHAs", async () => {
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
