import { describe, expect, it } from "vite-plus/test";

import {
  cleanCommitSubject,
  extractExplicitCommitBullets,
  formatQingzhouReleaseNotes,
  translateUpstreamChanges,
} from "./generate-release-notes.mjs";

describe("generate-release-notes", () => {
  it("strips conventional commit prefixes cleanly", () => {
    expect(cleanCommitSubject("feat(qingzhou): add header quota capsules")).toBe(
      "add header quota capsules",
    );
    expect(cleanCommitSubject("fix!: handle empty cache")).toBe("handle empty cache");
  });

  it("extracts explicit Chinese bullets from commit body when present", () => {
    const body = [
      "Detailed implementation notes.",
      "",
      "### 更新摘要",
      "- 顶栏新增 5 小时额度环形胶囊与星尘风弹窗",
      "- 待办支持直接拖入输入框（含未完成子任务）",
      "",
      "Tested locally.",
    ].join("\n");

    expect(extractExplicitCommitBullets(body)).toEqual([
      "顶栏新增 5 小时额度环形胶囊与星尘风弹窗",
      "待办支持直接拖入输入框（含未完成子任务）",
    ]);
  });

  it("formats combined Qingzhou + official upstream notes with folded full changelog", () => {
    const markdown = formatQingzhouReleaseNotes({
      version: "0.1.14-nightly.20261129.10",
      commitSha: "abcdef1234567890abcdef1234567890abcdef12",
      syncReason: "manual-sync",
      previousTag: "v0.1.13-nightly.20261128.9",
      customItems: [
        "顶栏新增 5 小时额度环形胶囊与星尘风弹窗",
        "产物面板固定 280px 高度并支持图片/示意图批注",
      ],
      customFullCommits: ["abcdef12 feat(qingzhou): batch update"],
      upstreamRepo: "pingdotgg/t3code",
      prevUpstreamTag: "v0.1.14-nightly.20261127.5359",
      currUpstreamTag: "v0.1.14-nightly.20261129.5400",
      currUpstreamSha: "1234567890abcdef1234567890abcdef12345678",
      upstreamItems: [
        "fix(web): keep sidebar scroll position on switch",
        "feat(desktop): improve Windows auto-update retry",
      ],
      upstreamCompareUrl: "https://github.com/pingdotgg/t3code/compare/f513ffe6f9a5...1234567890ab",
    });

    const summary = markdown.split("<details>")[0] ?? "";
    expect(summary).toContain("**v0.1.14-nightly.20261129.10** · 青舟定制 2 项 · 官方上游 2 项");
    expect(summary).toContain("- **青舟定制** 顶栏新增 5 小时额度环形胶囊与星尘风弹窗");
    expect(summary).toContain("- **官方上游** fix(web): keep sidebar scroll position on switch");
    expect(markdown).toContain("<summary>Full changelog</summary>");
    expect(markdown).toContain("对比上一版");
  });
});

it("translates upstream subjects in order and retains subjects without a usable translation", async () => {
  const items = ["keep sidebar scroll position", "show build status"];
  const result = await translateUpstreamChanges(items, {
    apiKey: "test",
    model: "test",
    request: async () =>
      Response.json({
        choices: [
          { message: { content: JSON.stringify({ translations: ["保留侧栏滚动位置", ""] }) } },
        ],
      }),
  });
  expect(result).toEqual(["保留侧栏滚动位置", "show build status"]);
  expect(await translateUpstreamChanges(items, { apiKey: undefined, model: "test" })).toEqual(
    items,
  );
});
