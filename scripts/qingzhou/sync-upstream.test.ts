// @effect-diagnostics nodeBuiltinImport:off -- Integration test drives real git CLI in temp repositories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { syncUpstream } from "./sync-upstream.mjs";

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

  // Fork branch removes upstream workflows and installs Qingzhou's workflow.
  git(repoDir, ["branch", "upstream-main"]);
  NodeFS.rmSync(NodePath.join(repoDir, ".github/workflows/ci.yml"));
  NodeFS.rmSync(NodePath.join(repoDir, ".github/workflows/release.yml"));
  const qingzhouWorkflow = "name: Qingzhou Sync and Release\non:\n  workflow_dispatch:\n";
  writeText(repoDir, ".github/workflows/qingzhou-sync-release.yml", qingzhouWorkflow);
  writeText(repoDir, "src/qingzhou.txt", "qingzhou-custom\n");
  git(repoDir, ["add", "-A"]);
  git(repoDir, ["commit", "-m", "feat(qingzhou): customize repo and workflows"]);

  return { repoDir, qingzhouWorkflow };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("syncUpstream", () => {
  it("merges upstream commits while discarding upstream .github/workflows changes", () => {
    const { repoDir, qingzhouWorkflow } = initBaseFixtureRepo();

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
    });

    expect(result.status).toBe("merged");
    expect(result.resolvedSha).toBe(upstreamSha);

    // Workflows directory must match pre-merge HEAD byte-for-byte with zero diff in the merge commit.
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
    expect(git(repoDir, ["diff", "--name-only", "HEAD~1", "HEAD", "--", ".github/workflows"])).toBe(
      "",
    );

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

  it("completes a merge commit cleanly when upstream only touched .github/workflows", () => {
    const { repoDir, qingzhouWorkflow } = initBaseFixtureRepo();

    git(repoDir, ["checkout", "upstream-main"]);
    writeText(repoDir, ".github/workflows/release.yml", "name: Upstream Release v2\n");
    writeText(repoDir, ".github/workflows/extra.yml", "name: Extra\n");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "ci: workflow-only upstream change"]);
    const upstreamSha = git(repoDir, ["rev-parse", "HEAD"]);

    git(repoDir, ["checkout", "main"]);
    const merged = syncUpstream({ cwd: repoDir, targetRef: upstreamSha });
    expect(merged.status).toBe("merged");
    expect(git(repoDir, ["diff", "--name-only", "HEAD~1", "HEAD", "--", ".github/workflows"])).toBe(
      "",
    );
    expect(
      NodeFS.readFileSync(
        NodePath.join(repoDir, ".github/workflows/qingzhou-sync-release.yml"),
        "utf8",
      ),
    ).toBe(qingzhouWorkflow);

    // Second sync against the same SHA must see it as an ancestor and skip.
    const second = syncUpstream({ cwd: repoDir, targetRef: upstreamSha });
    expect(second.status).toBe("up-to-date");
  });

  it("reports structured conflict status and leaves worktree clean on merge conflict", () => {
    const { repoDir, qingzhouWorkflow } = initBaseFixtureRepo();

    writeText(repoDir, "src/shared.txt", "qingzhou-version\n");
    git(repoDir, ["add", "src/shared.txt"]);
    git(repoDir, ["commit", "-m", "feat(qingzhou): edit shared file"]);
    const headBefore = git(repoDir, ["rev-parse", "HEAD"]);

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
    expect(
      NodeFS.readFileSync(
        NodePath.join(repoDir, ".github/workflows/qingzhou-sync-release.yml"),
        "utf8",
      ),
    ).toBe(qingzhouWorkflow);
  });

  it("returns up-to-date without creating an empty commit when target is already an ancestor", () => {
    const { repoDir } = initBaseFixtureRepo();
    const baseSha = git(repoDir, ["rev-parse", "upstream-main"]);
    const headBefore = git(repoDir, ["rev-parse", "HEAD"]);

    const result = syncUpstream({ cwd: repoDir, targetRef: baseSha });

    expect(result).toMatchObject({
      status: "up-to-date",
      targetRef: baseSha,
      headSha: headBefore,
    });
    expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(headBefore);
  });
});

describe("Qingzhou workflow compliance", () => {
  it("keeps only qingzhou-sync-release.yml on public runners with unsigned Windows nightly publishing", () => {
    const repoRoot = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));
    const workflowsDir = NodePath.join(repoRoot, ".github", "workflows");
    const files = NodeFS.readdirSync(workflowsDir).toSorted();
    expect(files).toEqual(["qingzhou-sync-release.yml"]);

    const workflowRaw = NodeFS.readFileSync(
      NodePath.join(workflowsDir, "qingzhou-sync-release.yml"),
      "utf8",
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

    const requireFromServer = NodeModule.createRequire(
      NodePath.join(repoRoot, "apps/server/package.json"),
    );
    const YAML = requireFromServer("yaml") as {
      parse: (source: string) => {
        on: {
          schedule: Array<{ cron: string }>;
          workflow_dispatch: { inputs: { mode: { options: string[]; default: string } } };
        };
        jobs: Record<string, { "runs-on": string }>;
      };
    };
    const parsed = YAML.parse(workflowRaw);

    expect(parsed.on.schedule).toEqual([{ cron: "17 */2 * * *" }]);
    expect(parsed.on.workflow_dispatch.inputs.mode.default).toBe("sync_and_build");
    expect(parsed.on.workflow_dispatch.inputs.mode.options).toEqual([
      "sync_and_build",
      "build_only",
    ]);
    expect(Object.keys(parsed.jobs)).toEqual(["check", "sync", "build-win"]);
    expect(parsed.jobs.check?.["runs-on"]).toBe("ubuntu-latest");
    expect(parsed.jobs.sync?.["runs-on"]).toBe("ubuntu-latest");
    expect(parsed.jobs["build-win"]?.["runs-on"]).toBe("windows-latest");
  });
});
