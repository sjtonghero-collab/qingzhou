import { describe, expect, it } from "vite-plus/test";

import {
  extractThreadArtifacts,
  type ArtifactCheckpointInput,
  type ArtifactTurnItemInput,
} from "./extractThreadArtifacts";

describe("extractThreadArtifacts", () => {
  it("extracts and deduplicates changed files across turns/checkpoints", () => {
    const checkpoints: ArtifactCheckpointInput[] = [
      {
        runId: "run-1",
        checkpointTurnCount: 1,
        files: [
          { path: "apps/web/src/App.tsx", kind: "modified", additions: 10, deletions: 2 },
          { path: "apps/web/src/styles.css", kind: "added", additions: 25, deletions: 0 },
        ],
      },
      {
        runId: "run-2",
        checkpointTurnCount: 2,
        files: [
          { path: "apps\\web\\src\\App.tsx", kind: "modified", additions: 4, deletions: 1 },
          { path: "node_modules/pkg/index.js", kind: "modified", additions: 1, deletions: 0 },
          { path: ".git/HEAD", kind: "modified", additions: 1, deletions: 0 },
        ],
      },
    ];
    const turnItems: ArtifactTurnItemInput[] = [
      {
        id: "item-cp-dup",
        type: "checkpoint",
        runId: "run-1",
        files: [{ path: "apps/web/src/App.tsx", kind: "modified", additions: 10, deletions: 2 }],
      },
      {
        id: "item-fc-dup",
        type: "file_change",
        runId: "run-2",
        fileName: "apps/web/src/App.tsx",
        additions: 4,
        deletions: 1,
      },
      {
        id: "item-fc-1",
        type: "file_change",
        runId: "run-3",
        fileName: "D:\\T3codeWorkspace\\projects\\demo\\README.md",
        additions: 6,
        deletions: 1,
      },
    ];

    const result = extractThreadArtifacts({
      turnItems,
      checkpoints,
      workspaceRoot: "D:\\T3codeWorkspace\\projects\\demo",
    });

    expect(result.changedFiles.map((file) => file.relativePath)).toEqual([
      "README.md",
      "apps/web/src/App.tsx",
      "apps/web/src/styles.css",
    ]);
    const appFile = result.changedFiles.find(
      (file) => file.relativePath === "apps/web/src/App.tsx",
    );
    expect(appFile).toMatchObject({
      fileName: "App.tsx",
      fullPath: "D:\\T3codeWorkspace\\projects\\demo\\apps\\web\\src\\App.tsx",
      additions: 14,
      deletions: 3,
      runId: "run-2",
    });
  });

  it("extracts generated images, html/docs, and build packages including Chinese Windows paths and file:/// links", () => {
    const turnItems: ArtifactTurnItemInput[] = [
      {
        id: "item-msg-1",
        type: "assistant_message",
        messageId: "msg-1",
        runId: "run-1",
        text: [
          "已完成验收，产物如下：",
          "- 截图：`D:\\T3codeWorkspace\\验收截图\\动态App\\v17.png`",
          "- 报告：[验收报告](file:///D:/T3codeWorkspace/%E9%AA%8C%E6%94%B6%E6%8A%A5%E5%91%8A/summary.html)",
          "- 文档：[设计稿](docs/设计文档.md#L12)",
          "- 安装包：已打包至 `D:\\Apps\\builds\\Qingzhou-0.1.14-x64.exe` 和 `D:\\Apps\\builds\\songhuo-release.apk`",
        ].join("\n"),
      },
    ];

    const result = extractThreadArtifacts({
      turnItems,
      workspaceRoot: "D:\\T3codeWorkspace\\projects\\gaizao-t3",
    });

    const byName = new Map(result.generatedFiles.map((file) => [file.fileName, file]));
    expect(byName.get("v17.png")).toMatchObject({
      kind: "image",
      fullPath: "D:\\T3codeWorkspace\\验收截图\\动态App\\v17.png",
    });
    expect(byName.get("summary.html")).toMatchObject({
      kind: "web",
      fullPath: "D:/T3codeWorkspace/验收报告/summary.html",
    });
    expect(byName.get("设计文档.md")).toMatchObject({
      kind: "document",
      relativePath: "docs/设计文档.md",
      fullPath: "D:\\T3codeWorkspace\\projects\\gaizao-t3\\docs\\设计文档.md",
      line: 12,
    });
    expect(byName.get("Qingzhou-0.1.14-x64.exe")).toMatchObject({
      kind: "package",
      fullPath: "D:\\Apps\\builds\\Qingzhou-0.1.14-x64.exe",
    });
    expect(byName.get("songhuo-release.apk")).toMatchObject({
      kind: "package",
      fullPath: "D:\\Apps\\builds\\songhuo-release.apk",
    });
  });

  it("filters out UNC network paths, node_modules/.git noise, and non-path slash words like 输入/输出", () => {
    const oversizedPath = `D:\\tmp\\${"a".repeat(520)}.png`;
    const turnItems: ArtifactTurnItemInput[] = [
      {
        id: "item-msg-2",
        type: "assistant_message",
        messageId: "msg-2",
        runId: "run-2",
        text: [
          "注意区分 输入/输出、a/b、新输入/缓存命中/输出 等文本。",
          "忽略网络共享 `\\\\fileserver\\share\\secret.png` 和 [UNC](file://evil-host/share/a.pdf) 和 `//corp-nas/data/report.html`。",
          "忽略依赖目录 `node_modules/vite/dist/index.html` 与 `.git/objects/info/packs.txt`。",
          `忽略超长异常路径 \`${oversizedPath}\`。`,
          "保留合法产物：`D:\\临时项目\\preview\\chart.png`。",
        ].join("\n"),
      },
    ];

    const result = extractThreadArtifacts({
      turnItems,
      workspaceRoot: "D:\\T3codeWorkspace\\projects\\gaizao-t3",
    });

    expect(result.generatedFiles.map((file) => file.fullPath)).toEqual([
      "D:\\临时项目\\preview\\chart.png",
    ]);
  });

  it("extracts external http/https links while skipping localhost/127.0.0.1 and deduplicating", () => {
    const turnItems: ArtifactTurnItemInput[] = [
      {
        id: "item-msg-1",
        type: "assistant_message",
        messageId: "msg-1",
        runId: "run-1",
        text: [
          "本地服务跑在 http://127.0.0.1:3000/dashboard 与 http://localhost:5173/test 和 http://[::1]:8080 。",
          "云端构建见 [GitHub Release](https://github.com/sjtonghero-collab/qingzhou/releases/tag/v1)。",
          "文档参考 https://docs.github.com/en/actions。",
        ].join("\n"),
      },
      {
        id: "item-msg-2",
        type: "assistant_message",
        messageId: "msg-2",
        runId: "run-2",
        text: [
          "再次引用 [最新 Release](https://github.com/sjtonghero-collab/qingzhou/releases/tag/v1) 和 https://example.com/guide。",
          "```txt",
          "https://ignored-inside-code-fence.example.com/raw",
          "```",
        ].join("\n"),
      },
    ];

    const result = extractThreadArtifacts({ turnItems });

    expect(result.externalLinks.map((link) => ({ url: link.url, label: link.label }))).toEqual([
      { url: "https://example.com/guide", label: null },
      {
        url: "https://github.com/sjtonghero-collab/qingzhou/releases/tag/v1",
        label: "最新 Release",
      },
      { url: "https://docs.github.com/en/actions", label: null },
    ]);
  });

  it("extracts clean per-turn result summaries stripping fenced code blocks and keeping turn/message anchor", () => {
    const turnItems: ArtifactTurnItemInput[] = [
      {
        id: "item-1",
        type: "assistant_message",
        messageId: "msg-1",
        runId: "run-1",
        text: [
          "```ts",
          "const ignored = true;",
          "```",
          "",
          "## **第 1 阶段已全部完工**：青舟已安装到 D 盘并通过升级验收。",
          "",
          "详细说明在下面。",
        ].join("\n"),
      },
      {
        id: "item-2a",
        type: "assistant_message",
        messageId: "msg-2a",
        runId: "run-2",
        text: "正在检查代码改动……",
      },
      {
        id: "item-2b",
        type: "assistant_message",
        messageId: "msg-2b",
        runId: "run-2",
        text: "**结论**：产物墙核心引擎已完成，所有 6 项单元测试全部通过。",
      },
    ];

    const result = extractThreadArtifacts({ turnItems });

    expect(result.turnSummaries).toHaveLength(2);
    expect(result.turnSummaries[0]).toMatchObject({
      messageId: "msg-2b",
      runId: "run-2",
      turnNumber: 2,
      summary: "结论：产物墙核心引擎已完成，所有 6 项单元测试全部通过。",
    });
    expect(result.turnSummaries[1]).toMatchObject({
      messageId: "msg-1",
      runId: "run-1",
      turnNumber: 1,
      summary: "第 1 阶段已全部完工：青舟已安装到 D 盘并通过升级验收。",
    });
  });

  it("caps items per category cleanly on oversized threads and returns empty groups on empty threads", () => {
    const empty = extractThreadArtifacts({ turnItems: [], checkpoints: [] });
    expect(empty).toEqual({
      changedFiles: [],
      generatedFiles: [],
      externalLinks: [],
      turnSummaries: [],
      totalCount: 0,
      truncated: {
        changedFiles: false,
        generatedFiles: false,
        externalLinks: false,
        turnSummaries: false,
      },
    });

    const checkpoints: ArtifactCheckpointInput[] = [
      {
        runId: "run-big",
        files: Array.from({ length: 15 }, (_, index) => ({
          path: `src/file-${index}.ts`,
          kind: "modified",
          additions: 1,
          deletions: 0,
        })),
      },
    ];
    const turnItems: ArtifactTurnItemInput[] = Array.from({ length: 12 }, (_, index) => ({
      id: `item-${index}`,
      type: "assistant_message",
      messageId: `msg-${index}`,
      runId: `run-${index}`,
      text: `完成第 ${index + 1} 轮：生成 \`D:\\out\\shot-${index}.png\`，链接 https://example.com/r/${index}`,
    }));

    const capped = extractThreadArtifacts({
      turnItems,
      checkpoints,
      workspaceRoot: "D:\\repo",
      limits: {
        maxChangedFiles: 5,
        maxGeneratedFiles: 4,
        maxExternalLinks: 3,
        maxTurnSummaries: 2,
      },
    });

    expect(capped.changedFiles).toHaveLength(5);
    expect(capped.generatedFiles).toHaveLength(4);
    expect(capped.externalLinks).toHaveLength(3);
    expect(capped.turnSummaries).toHaveLength(2);
    expect(capped.truncated).toEqual({
      changedFiles: true,
      generatedFiles: true,
      externalLinks: true,
      turnSummaries: true,
    });
    expect(capped.totalCount).toBe(14);
  });
});
