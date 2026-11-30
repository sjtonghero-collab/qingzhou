// @effect-diagnostics nodeBuiltinImport:off -- Integration test drives real git CLI in temp repositories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  readUpstreamSyncState,
  syncUpstream,
  UPSTREAM_SYNC_STATE_REL_PATH,
} from "./sync-upstream.mjs";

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

function writeSyncState(
  root: string,
  state: {
    upstreamRepo: string;
    lastSyncedSha: string;
    lastSyncedTag: string;
    syncedAt: string;
  },
): void {
  writeText(root, UPSTREAM_SYNC_STATE_REL_PATH, `${JSON.stringify(state, null, 2)}\n`);
}

function initBaseFixtureRepo() {
  const repoDir = createTempDir("qingzhou-sync-test-");
  git(repoDir, ["init", "--initial-branch=main"]);
  git(repoDir, ["config", "core.autocrlf", "false"]);
  git(repoDir, ["config", "user.name", "Qingzhou Test"]);
  git(repoDir, ["config", "user.email", "qingzhou-test@example.com"]);

  writeText(repoDir, "src/app.txt", "line1\nline2\n");
  writeText(repoDir, "src/shared.txt", "base-content\n");
  writeText(repoDir, ".github/workflows/ci.yml", "name: Upstream CI\n");
  writeText(repoDir, ".github/workflows/release.yml", "name: Upstream Release\n");
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "chore: initial upstream base"]);
  const baseSha = git(repoDir, ["rev-parse", "HEAD"]);

  // Fork branch removes upstream workflows, installs Qingzhou's workflow, and writes sync watermark.
  git(repoDir, ["branch", "upstream-main"]);
  NodeFS.rmSync(NodePath.join(repoDir, ".github/workflows/ci.yml"));
  NodeFS.rmSync(NodePath.join(repoDir, ".github/workflows/release.yml"));
  const qingzhouWorkflow = "name: Qingzhou Sync and Release\non:\n  workflow_dispatch:\n";
  writeText(repoDir, ".github/workflows/qingzhou-sync-release.yml", qingzhouWorkflow);
  writeText(repoDir, "src/qingzhou.txt", "qingzhou-custom\n");
  writeSyncState(repoDir, {
    upstreamRepo: "pingdotgg/t3code",
    lastSyncedSha: baseSha,
    lastSyncedTag: "",
    syncedAt: "2026-11-28T00:00:00Z",
  });
  git(repoDir, ["add", "-A"]);
  git(repoDir, ["commit", "-m", "feat(qingzhou): customize repo and workflows"]);

  return { repoDir, qingzhouWorkflow, baseSha };
}

function getHeadParentShas(repoDir: string): string[] {
  const tokens = git(repoDir, ["rev-list", "--parents", "-n", "1", "HEAD"]).split(/\s+/);
  return tokens.slice(1);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("syncUpstream", () => {
  it("creates a single-parent 3-way merge commit, keeps .github/workflows unchanged, and updates watermark", () => {
    const { repoDir, qingzhouWorkflow } = initBaseFixtureRepo();
    const headBefore = git(repoDir, ["rev-parse", "HEAD"]);

    // Advance upstream with workflow edits (modify/delete conflict), workflow additions, and app code.
    git(repoDir, ["checkout", "upstream-main"]);
    writeText(repoDir, ".github/workflows/ci.yml", "name: Upstream CI v2\n");
    writeText(repoDir, ".github/workflows/new.yml", "name: New Upstream Workflow\n");
    writeText(repoDir, "src/app.txt", "line1\nline2\nupstream-line3\n");
    writeText(repoDir, "src/upstream-feature.txt", "new-upstream-feature\n");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: upstream business and workflow changes"]);
    const upstreamSha = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["checkout", "main"]);
    const result = syncUpstream({
      cwd: repoDir,
      targetRef: upstreamSha,
      label: "v0.1.14",
      now: "2026-11-28T06:00:00Z",
    });

    expect(result.status).toBe("merged");
    expect(result.resolvedSha).toBe(upstreamSha);
    expect(result.lastSyncedSha).toBe(upstreamSha);
    expect(result.discardedWorkflowPaths).toEqual([
      ".github/workflows/ci.yml",
      ".github/workflows/new.yml",
    ]);

    // Single parent only: never pulls upstream workflow-modifying commits into push ancestry.
    expect(getHeadParentShas(repoDir)).toEqual([headBefore]);
    expect(git(repoDir, ["diff", "--name-only", "HEAD~1", "HEAD", "--", ".github/workflows"])).toBe(
      "",
    );

    // Workflows directory must match pre-merge HEAD byte-for-byte.
    const workflowEntries = NodeFS.readdirSync(
      NodePath.join(repoDir, ".github/workflows"),
    ).toSorted();
    expect(workflowEntries).toEqual(["qingzhou-sync-release.yml"]);
    expect(
      NodeFS.readFileSync(
        NodePath.join(repoDir, ".github/workflows/qingzhou-sync-release.yml"),
        "utf8",
      ),
    ).toBe(qingzhouWorkflow);

    // Watermark updated to new upstream SHA.
    expect(readUpstreamSyncState(repoDir)).toEqual({
      upstreamRepo: "pingdotgg/t3code",
      lastSyncedSha: upstreamSha,
      lastSyncedTag: "v0.1.14",
      syncedAt: "2026-11-28T06:00:00Z",
    });

    // Business changes from both upstream and Qingzhou are preserved.
    expect(NodeFS.readFileSync(NodePath.join(repoDir, "src/app.txt"), "utf8")).toBe(
      "line1\nline2\nupstream-line3\n",
    );
    expect(NodeFS.readFileSync(NodePath.join(repoDir, "src/upstream-feature.txt"), "utf8")).toBe(
      "new-upstream-feature\n",
    );
    expect(NodeFS.readFileSync(NodePath.join(repoDir, "src/qingzhou.txt"), "utf8")).toBe(
      "qingzhou-custom\n",
    );
    expect(git(repoDir, ["status", "--porcelain"])).toBe("");
  });

  it("cleanly performs two consecutive single-parent 3-way syncs while preserving Qingzhou customizations", () => {
    const { repoDir, qingzhouWorkflow } = initBaseFixtureRepo();

    // First upstream commit (business + workflow edits).
    git(repoDir, ["checkout", "upstream-main"]);
    writeText(repoDir, ".github/workflows/ci.yml", "name: Upstream CI v2\n");
    writeText(repoDir, "src/app.txt", "line1\nline2\nupstream-v1\n");
    writeText(repoDir, "src/upstream-v1.txt", "v1\n");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: upstream round 1"]);
    const upstreamSha1 = git(repoDir, ["rev-parse", "HEAD"]);

    // First sync on main.
    git(repoDir, ["checkout", "main"]);
    const headBeforeSync1 = git(repoDir, ["rev-parse", "HEAD"]);
    const sync1 = syncUpstream({
      cwd: repoDir,
      targetRef: upstreamSha1,
      label: "v0.1.15-nightly.20261128.1",
      now: "2026-11-28T21:17:00Z",
    });
    expect(sync1.status).toBe("merged");
    expect(getHeadParentShas(repoDir)).toEqual([headBeforeSync1]);
    expect(readUpstreamSyncState(repoDir).lastSyncedSha).toBe(upstreamSha1);

    // Local Qingzhou customization added between sync 1 and sync 2.
    writeText(repoDir, "src/qingzhou-extra.txt", "qingzhou-round2\n");
    git(repoDir, ["add", "src/qingzhou-extra.txt"]);
    git(repoDir, ["commit", "-m", "feat(qingzhou): add extra customization"]);
    const headBeforeSync2 = git(repoDir, ["rev-parse", "HEAD"]);

    // Second upstream commit builds on round 1 (business + workflow edits + deletions).
    git(repoDir, ["checkout", "upstream-main"]);
    writeText(repoDir, ".github/workflows/ci.yml", "name: Upstream CI v3\n");
    writeText(repoDir, ".github/workflows/brand-new.yml", "name: Brand New\n");
    writeText(repoDir, "src/app.txt", "line1\nline2\nupstream-v1\nupstream-v2\n");
    writeText(repoDir, "src/upstream-v2.txt", "v2\n");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: upstream round 2"]);
    const upstreamSha2 = git(repoDir, ["rev-parse", "HEAD"]);

    // Second sync uses upstreamSha1 as merge-base and cleanly merges round 2.
    git(repoDir, ["checkout", "main"]);
    const sync2 = syncUpstream({
      cwd: repoDir,
      targetRef: upstreamSha2,
      label: "v0.1.15-nightly.20261129.2",
      now: "2026-11-29T21:17:00Z",
    });

    expect(sync2.status).toBe("merged");
    expect(sync2.lastSyncedSha).toBe(upstreamSha2);
    expect(getHeadParentShas(repoDir)).toEqual([headBeforeSync2]);
    expect(git(repoDir, ["diff", "--name-only", "HEAD~1", "HEAD", "--", ".github/workflows"])).toBe(
      "",
    );
    expect(NodeFS.readdirSync(NodePath.join(repoDir, ".github/workflows")).toSorted()).toEqual([
      "qingzhou-sync-release.yml",
    ]);
    expect(
      NodeFS.readFileSync(
        NodePath.join(repoDir, ".github/workflows/qingzhou-sync-release.yml"),
        "utf8",
      ),
    ).toBe(qingzhouWorkflow);

    expect(readUpstreamSyncState(repoDir)).toEqual({
      upstreamRepo: "pingdotgg/t3code",
      lastSyncedSha: upstreamSha2,
      lastSyncedTag: "v0.1.15-nightly.20261129.2",
      syncedAt: "2026-11-29T21:17:00Z",
    });
    expect(NodeFS.readFileSync(NodePath.join(repoDir, "src/app.txt"), "utf8")).toBe(
      "line1\nline2\nupstream-v1\nupstream-v2\n",
    );
    expect(NodeFS.readFileSync(NodePath.join(repoDir, "src/upstream-v1.txt"), "utf8")).toBe("v1\n");
    expect(NodeFS.readFileSync(NodePath.join(repoDir, "src/upstream-v2.txt"), "utf8")).toBe("v2\n");
    expect(NodeFS.readFileSync(NodePath.join(repoDir, "src/qingzhou.txt"), "utf8")).toBe(
      "qingzhou-custom\n",
    );
    expect(NodeFS.readFileSync(NodePath.join(repoDir, "src/qingzhou-extra.txt"), "utf8")).toBe(
      "qingzhou-round2\n",
    );
    expect(git(repoDir, ["status", "--porcelain"])).toBe("");

    // Re-syncing either upstreamSha1 or upstreamSha2 is now up-to-date.
    expect(syncUpstream({ cwd: repoDir, targetRef: upstreamSha1 }).status).toBe("up-to-date");
    expect(syncUpstream({ cwd: repoDir, targetRef: upstreamSha2 }).status).toBe("up-to-date");
  });

  it("advances watermark cleanly with single parent when upstream only touched .github/workflows", () => {
    const { repoDir, qingzhouWorkflow } = initBaseFixtureRepo();
    const headBefore = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["checkout", "upstream-main"]);
    writeText(repoDir, ".github/workflows/release.yml", "name: Upstream Release v2\n");
    writeText(repoDir, ".github/workflows/extra.yml", "name: Extra\n");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "ci: workflow-only upstream change"]);
    const upstreamSha = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["checkout", "main"]);
    const merged = syncUpstream({ cwd: repoDir, targetRef: upstreamSha });
    expect(merged.status).toBe("merged");
    expect(getHeadParentShas(repoDir)).toEqual([headBefore]);
    expect(git(repoDir, ["diff", "--name-only", "HEAD~1", "HEAD", "--", ".github/workflows"])).toBe(
      "",
    );
    expect(git(repoDir, ["diff", "--name-only", "HEAD~1", "HEAD"])).toBe(
      UPSTREAM_SYNC_STATE_REL_PATH,
    );
    expect(readUpstreamSyncState(repoDir).lastSyncedSha).toBe(upstreamSha);
    expect(
      NodeFS.readFileSync(
        NodePath.join(repoDir, ".github/workflows/qingzhou-sync-release.yml"),
        "utf8",
      ),
    ).toBe(qingzhouWorkflow);

    // Second sync against the same SHA must see it via lastSyncedSha and skip.
    const second = syncUpstream({ cwd: repoDir, targetRef: upstreamSha });
    expect(second.status).toBe("up-to-date");
  });

  it("reports structured conflict status and leaves worktree and watermark untouched on merge conflict", () => {
    const { repoDir, qingzhouWorkflow } = initBaseFixtureRepo();

    writeText(repoDir, "src/shared.txt", "qingzhou-version\n");
    git(repoDir, ["add", "src/shared.txt"]);
    git(repoDir, ["commit", "-m", "feat(qingzhou): edit shared file"]);
    const headBefore = git(repoDir, ["rev-parse", "HEAD"]);
    const stateBefore = NodeFS.readFileSync(
      NodePath.join(repoDir, UPSTREAM_SYNC_STATE_REL_PATH),
      "utf8",
    );

    git(repoDir, ["checkout", "upstream-main"]);
    writeText(repoDir, "src/shared.txt", "upstream-conflicting-version\n");
    writeText(repoDir, ".github/workflows/ci.yml", "name: Upstream CI conflict\n");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "feat: upstream conflicting edit"]);
    const upstreamSha = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["checkout", "main"]);
    const result = syncUpstream({ cwd: repoDir, targetRef: upstreamSha });

    expect(result).toMatchObject({
      status: "conflict",
      targetRef: upstreamSha,
      conflictFiles: ["src/shared.txt"],
    });
    expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(headBefore);
    expect(git(repoDir, ["status", "--porcelain"])).toBe("");
    expect(NodeFS.existsSync(NodePath.join(repoDir, ".git/MERGE_HEAD"))).toBe(false);
    expect(NodeFS.readFileSync(NodePath.join(repoDir, UPSTREAM_SYNC_STATE_REL_PATH), "utf8")).toBe(
      stateBefore,
    );
    expect(
      NodeFS.readFileSync(
        NodePath.join(repoDir, ".github/workflows/qingzhou-sync-release.yml"),
        "utf8",
      ),
    ).toBe(qingzhouWorkflow);
  });

  it("returns up-to-date without creating an empty commit when target is already synced", () => {
    const { repoDir, baseSha } = initBaseFixtureRepo();
    const headBefore = git(repoDir, ["rev-parse", "HEAD"]);

    const result = syncUpstream({ cwd: repoDir, targetRef: baseSha });

    expect(result).toMatchObject({
      status: "up-to-date",
      targetRef: baseSha,
      headSha: headBefore,
      lastSyncedSha: baseSha,
    });
    expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(headBefore);
  });

  it("auto-merges adjacent key additions in apps/web/src/i18n/translations/*.json without conflict", () => {
    const { repoDir } = initBaseFixtureRepo();
    const zhPath = "apps/web/src/i18n/translations/zh.json";

    // Seed base catalog on both upstream-main and main via a clean baseline.
    git(repoDir, ["checkout", "upstream-main"]);
    writeText(repoDir, zhPath, `${JSON.stringify({ k1: "一", k2: "二" }, null, 2)}\n`);
    git(repoDir, ["add", zhPath]);
    git(repoDir, ["commit", "-m", "feat: seed zh catalog"]);
    const seededBase = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["checkout", "main"]);
    expect(syncUpstream({ cwd: repoDir, targetRef: seededBase }).status).toBe("merged");

    // Qingzhou appends its own keys at the end of zh.json.
    writeText(
      repoDir,
      zhPath,
      `${JSON.stringify({ k1: "一", k2: "二", qz1: "青舟待办" }, null, 2)}\n`,
    );
    git(repoDir, ["add", zhPath]);
    git(repoDir, ["commit", "-m", "feat(qingzhou): add todo translation"]);

    // Upstream appends different keys at the same end of zh.json (guaranteed textual conflict).
    git(repoDir, ["checkout", "upstream-main"]);
    writeText(
      repoDir,
      zhPath,
      `${JSON.stringify({ k1: "一", k2: "二改", up1: "上游新词" }, null, 2)}\n`,
    );
    git(repoDir, ["add", zhPath]);
    git(repoDir, ["commit", "-m", "feat: upstream translation update"]);
    const upstreamSha = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["checkout", "main"]);
    const merged = syncUpstream({ cwd: repoDir, targetRef: upstreamSha });
    expect(merged.status).toBe("merged");
    expect(JSON.parse(NodeFS.readFileSync(NodePath.join(repoDir, zhPath), "utf8"))).toEqual({
      k1: "一",
      k2: "二改",
      up1: "上游新词",
      qz1: "青舟待办",
    });
  });

  it("still reports conflict when both sides change the same i18n key differently", () => {
    const { repoDir } = initBaseFixtureRepo();
    const zhPath = "apps/web/src/i18n/translations/zh.json";

    git(repoDir, ["checkout", "upstream-main"]);
    writeText(repoDir, zhPath, `${JSON.stringify({ k1: "一" }, null, 2)}\n`);
    git(repoDir, ["add", zhPath]);
    git(repoDir, ["commit", "-m", "feat: seed zh catalog"]);
    const seededBase = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["checkout", "main"]);
    expect(syncUpstream({ cwd: repoDir, targetRef: seededBase }).status).toBe("merged");

    writeText(repoDir, zhPath, `${JSON.stringify({ k1: "青舟改" }, null, 2)}\n`);
    git(repoDir, ["add", zhPath]);
    git(repoDir, ["commit", "-m", "feat(qingzhou): edit k1"]);

    git(repoDir, ["checkout", "upstream-main"]);
    writeText(repoDir, zhPath, `${JSON.stringify({ k1: "上游改" }, null, 2)}\n`);
    git(repoDir, ["add", zhPath]);
    git(repoDir, ["commit", "-m", "feat: upstream edit k1"]);
    const upstreamSha = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["checkout", "main"]);
    const result = syncUpstream({ cwd: repoDir, targetRef: upstreamSha });
    expect(result).toMatchObject({
      status: "conflict",
      conflictFiles: [zhPath],
    });
  });
});

describe("Qingzhou workflow compliance", () => {
  it("keeps only qingzhou-sync-release.yml on public runners with single-parent sync and unsigned Windows publishing", () => {
    const repoRoot = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));
    const workflowsDir = NodePath.join(repoRoot, ".github", "workflows");
    const files = NodeFS.readdirSync(workflowsDir).toSorted();
    expect(files).toEqual(["qingzhou-sync-release.yml"]);

    const syncState = readUpstreamSyncState(repoRoot);
    expect(syncState.upstreamRepo).toBe("pingdotgg/t3code");
    expect(syncState.lastSyncedSha).toMatch(/^[0-9a-f]{40}$/);

    const workflowRaw = NodeFS.readFileSync(
      NodePath.join(workflowsDir, "qingzhou-sync-release.yml"),
      "utf8",
    );
    expect(workflowRaw).toContain(
      'result_json="$(node scripts/qingzhou/check-upstream-release.mjs --fetch-upstream --github-output --force-nightly)"',
    );
    expect(workflowRaw).not.toMatch(/blacksmith/i);
    expect(workflowRaw).not.toContain("--wsl-runtime");
    expect(workflowRaw).not.toContain("--signed");
    expect(workflowRaw).not.toContain("nightly-x64.yml");
    expect(workflowRaw).toContain("release/nightly.yml");
    expect(workflowRaw).toContain("T3CODE_CLERK_PUBLISHABLE_KEY");
    expect(workflowRaw).toContain("T3CODE_CLERK_JWT_TEMPLATE");
    expect(workflowRaw).toContain("T3CODE_CLERK_CLI_OAUTH_CLIENT_ID");
    expect(workflowRaw).toContain("T3CODE_RELAY_URL");
    expect(workflowRaw).toContain("updaterCacheDirName: qingzhou-updater");
    expect(workflowRaw).toContain("publisherName");
    expect(workflowRaw).toContain("steps.verify_qingzhou.outcome == 'failure'");
    expect(workflowRaw).toContain("steps.push_main.outcome == 'failure'");
    expect(workflowRaw).toContain("git rev-list --parents -n 1 HEAD");
    expect(workflowRaw).toContain("apps/web/src/components/chat/ThreadDetailsUsage.logic.test.ts");
    expect(workflowRaw).toContain(
      "vp run --filter @t3tools/desktop --filter t3 --filter @t3tools/web --filter @t3tools/scripts typecheck",
    );

    const requireFromServer = NodeModule.createRequire(
      NodePath.join(repoRoot, "apps/server/package.json"),
    );
    const YAML = requireFromServer("yaml") as {
      parse: (source: string) => {
        on: {
          schedule: Array<{ cron: string }>;
          workflow_dispatch: { inputs: { mode: { options: string[]; default: string } } };
        };
        jobs: Record<
          string,
          {
            "runs-on": string;
            needs?: string[];
            if?: string;
            steps?: Array<{ id?: string; shell?: string; run?: string }>;
          }
        >;
      };
    };
    const parsed = YAML.parse(workflowRaw);

    expect(parsed.on.schedule).toEqual([{ cron: "17,47 * * * *" }]);
    expect(parsed.on.workflow_dispatch.inputs.mode.default).toBe("sync_and_build");
    expect(parsed.on.workflow_dispatch.inputs.mode.options).toEqual([
      "sync_and_build",
      "build_only",
    ]);
    expect(Object.keys(parsed.jobs)).toEqual(["check", "sync", "build-win", "report-failure"]);
    expect(parsed.jobs.check?.["runs-on"]).toBe("ubuntu-latest");
    expect(parsed.jobs.sync?.["runs-on"]).toBe("ubuntu-latest");
    expect(parsed.jobs["build-win"]?.["runs-on"]).toBe("windows-latest");
    expect(parsed.jobs["report-failure"]?.["runs-on"]).toBe("ubuntu-latest");
    expect(parsed.jobs["report-failure"]?.needs).toEqual(["check", "sync", "build-win"]);
    expect(parsed.jobs["report-failure"]?.if).toBe("${{ failure() }}");

    const pnpmStoreStep = parsed.jobs["build-win"]?.steps?.find((step) => step.id === "pnpm_store");
    expect(pnpmStoreStep?.shell).toBe("bash");
    expect(pnpmStoreStep?.run).toContain('echo "path=$store_dir" >> "$GITHUB_OUTPUT"');
  });
});
