import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ArtifactWallPanelView, type ArtifactFileExistence } from "./ArtifactWallPanel";
import { ThreadDetailsArtifactsView } from "./ThreadDetailsArtifacts";
import type { ThreadArtifactsResult } from "./extractThreadArtifacts";

function makeSampleArtifacts(): ThreadArtifactsResult {
  return {
    generatedFiles: [
      {
        id: "generated:shot-1",
        path: "D:\\T3codeWorkspace\\验收截图\\动态App\\v17.png",
        fullPath: "D:\\T3codeWorkspace\\验收截图\\动态App\\v17.png",
        relativePath: null,
        fileName: "v17.png",
        directory: "D:\\T3codeWorkspace\\验收截图\\动态App",
        kind: "image",
        source: "inline-code",
        messageId: "msg-1",
        runId: "run-1",
      },
      {
        id: "generated:missing-1",
        path: "D:\\临时项目\\deleted-report.html",
        fullPath: "D:\\临时项目\\deleted-report.html",
        relativePath: null,
        fileName: "deleted-report.html",
        directory: "D:\\临时项目",
        kind: "web",
        source: "markdown-link",
        messageId: "msg-2",
        runId: "run-2",
      },
    ],
    changedFiles: [
      {
        id: "changed:app-tsx",
        path: "apps/web/src/App.tsx",
        fullPath: "D:\\repo\\apps\\web\\src\\App.tsx",
        relativePath: "apps/web/src/App.tsx",
        fileName: "App.tsx",
        directory: "apps/web/src",
        kind: "modified",
        additions: 12,
        deletions: 3,
        runId: "run-1",
      },
    ],
    externalLinks: [
      {
        id: "link:release-v2",
        url: "https://github.com/sjtonghero-collab/qingzhou/releases/tag/v2",
        label: "Qingzhou v2 Release",
        host: "github.com",
        messageId: "msg-1",
        runId: "run-1",
      },
    ],
    turnSummaries: [
      {
        id: "summary:run-2",
        messageId: "msg-2",
        runId: "run-2",
        turnNumber: 2,
        summary: "第 2 阶段产物墙面板已就绪并支持一键定位文件。",
        quote: "第 2 阶段产物墙面板已就绪",
      },
    ],
    totalCount: 5,
    truncated: {
      changedFiles: false,
      generatedFiles: false,
      externalLinks: false,
      turnSummaries: false,
    },
  };
}

function makeEmptyArtifacts(): ThreadArtifactsResult {
  return {
    generatedFiles: [],
    changedFiles: [],
    externalLinks: [],
    turnSummaries: [],
    totalCount: 0,
    truncated: {
      changedFiles: false,
      generatedFiles: false,
      externalLinks: false,
      turnSummaries: false,
    },
  };
}

describe("ArtifactWallPanelView", () => {
  it("renders 4 grouped sections with counts and supports category filter tabs", async () => {
    const artifacts = makeSampleArtifacts();
    await using screen = await render(
      <ArtifactWallPanelView
        artifacts={artifacts}
        environmentId={null}
        canRevealInFolder
        resolveFileExistence={() => "exists"}
        onOpenFile={vi.fn()}
        onRevealFile={vi.fn()}
        onCopyText={vi.fn()}
        onOpenExternalUrl={vi.fn()}
        onJumpToMessage={vi.fn()}
      />,
    );

    await expect.element(screen.getByText("v17.png")).toBeVisible();
    await expect.element(screen.getByText("App.tsx")).toBeVisible();
    await expect.element(screen.getByText("Qingzhou v2 Release")).toBeVisible();
    await expect
      .element(screen.getByText("第 2 阶段产物墙面板已就绪并支持一键定位文件。"))
      .toBeVisible();

    const filters = screen.getByRole("group", { name: "Filter artifacts" });
    await filters.getByRole("button", { name: /^Changed files/ }).click();
    await expect.element(screen.getByText("App.tsx")).toBeVisible();
    await expect.element(screen.getByText("Qingzhou v2 Release")).not.toBeInTheDocument();

    await filters.getByRole("button", { name: /^Links/ }).click();
    await expect.element(screen.getByText("Qingzhou v2 Release")).toBeVisible();
    await expect.element(screen.getByText("App.tsx")).not.toBeInTheDocument();

    await filters.getByRole("button", { name: /^All/ }).click();
    await expect.element(screen.getByText("v17.png")).toBeVisible();
    await expect.element(screen.getByText("App.tsx")).toBeVisible();
  });

  it("marks missing local files as removed and disables open/reveal actions", async () => {
    const artifacts = makeSampleArtifacts();
    const resolveFileExistence = (fullPath: string): ArtifactFileExistence =>
      fullPath.includes("deleted-report.html") ? "missing" : "exists";

    await using screen = await render(
      <ArtifactWallPanelView
        artifacts={artifacts}
        environmentId={null}
        canRevealInFolder
        resolveFileExistence={resolveFileExistence}
        onOpenFile={vi.fn()}
        onRevealFile={vi.fn()}
        onCopyText={vi.fn()}
        onOpenExternalUrl={vi.fn()}
        onJumpToMessage={vi.fn()}
      />,
    );

    const missingRow = screen
      .getByRole("listitem")
      .filter({ has: page.getByText("deleted-report.html") });
    await expect.element(missingRow.getByText("File removed")).toBeVisible();
    await expect.element(missingRow.getByRole("button", { name: "Open file" })).toBeDisabled();
    await expect
      .element(missingRow.getByRole("button", { name: "Reveal in folder" }))
      .toBeDisabled();
    await expect.element(missingRow.getByRole("button", { name: "Copy path" })).not.toBeDisabled();
  });

  it("invokes open, reveal-in-folder, copy-path, and open-external-link actions cleanly", async () => {
    const artifacts = makeSampleArtifacts();
    const onOpenFile = vi.fn();
    const onRevealFile = vi.fn();
    const onCopyText = vi.fn();
    const onOpenExternalUrl = vi.fn();
    const onJumpToMessage = vi.fn();

    await using screen = await render(
      <ArtifactWallPanelView
        artifacts={artifacts}
        environmentId={null}
        canRevealInFolder
        resolveFileExistence={() => "exists"}
        onOpenFile={onOpenFile}
        onRevealFile={onRevealFile}
        onCopyText={onCopyText}
        onOpenExternalUrl={onOpenExternalUrl}
        onJumpToMessage={onJumpToMessage}
      />,
    );

    const imageRow = screen.getByRole("listitem").filter({ has: page.getByText("v17.png") });
    await imageRow.getByRole("button", { name: "Open file" }).click();
    expect(onOpenFile).toHaveBeenCalledWith({
      fullPath: "D:\\T3codeWorkspace\\验收截图\\动态App\\v17.png",
      relativePath: null,
      kind: "image",
      line: undefined,
    });

    await imageRow.getByRole("button", { name: "Reveal in folder" }).click();
    expect(onRevealFile).toHaveBeenCalledWith("D:\\T3codeWorkspace\\验收截图\\动态App\\v17.png");

    await imageRow.getByRole("button", { name: "Copy path" }).click();
    expect(onCopyText).toHaveBeenCalledWith("D:\\T3codeWorkspace\\验收截图\\动态App\\v17.png");

    const linkRow = screen
      .getByRole("listitem")
      .filter({ has: page.getByText("Qingzhou v2 Release") });
    await linkRow.getByRole("button", { name: "Open link" }).click();
    expect(onOpenExternalUrl).toHaveBeenCalledWith(
      "https://github.com/sjtonghero-collab/qingzhou/releases/tag/v2",
    );

    const summaryRow = screen
      .getByRole("listitem")
      .filter({ has: page.getByText("第 2 阶段产物墙面板已就绪并支持一键定位文件。") });
    await summaryRow.getByRole("button", { name: "Jump to message" }).click();
    expect(onJumpToMessage).toHaveBeenCalledWith("msg-2", "第 2 阶段产物墙面板已就绪");
  });

  it("gracefully degrades reveal action in non-desktop web/mobile environment without throwing", async () => {
    const artifacts = makeSampleArtifacts();
    const onOpenFile = vi.fn();
    const onCopyText = vi.fn();

    await using screen = await render(
      <ArtifactWallPanelView
        artifacts={artifacts}
        environmentId={null}
        canRevealInFolder={false}
        resolveFileExistence={() => "exists"}
        onOpenFile={onOpenFile}
        onRevealFile={vi.fn()}
        onCopyText={onCopyText}
        onOpenExternalUrl={vi.fn()}
        onJumpToMessage={vi.fn()}
      />,
    );

    const imageRow = screen.getByRole("listitem").filter({ has: page.getByText("v17.png") });
    await expect
      .element(imageRow.getByRole("button", { name: "Reveal in folder" }))
      .not.toBeInTheDocument();
    await expect.element(imageRow.getByRole("button", { name: "Open file" })).toBeVisible();
    await expect.element(imageRow.getByRole("button", { name: "Copy path" })).toBeVisible();
  });

  it("renders clean empty state when thread has no artifacts", async () => {
    await using screen = await render(
      <ArtifactWallPanelView
        artifacts={makeEmptyArtifacts()}
        environmentId={null}
        canRevealInFolder={false}
        resolveFileExistence={() => "exists"}
        onOpenFile={vi.fn()}
        onRevealFile={vi.fn()}
        onCopyText={vi.fn()}
        onOpenExternalUrl={vi.fn()}
        onJumpToMessage={vi.fn()}
      />,
    );

    await expect.element(screen.getByText("No artifacts in this conversation yet")).toBeVisible();
  });
});

describe("ThreadDetailsArtifactsView", () => {
  it("renders inline artifact rows in the right details panel and opens files, links, and the full wall", async () => {
    const artifacts = makeSampleArtifacts();
    const onOpenAll = vi.fn();
    const onOpenFile = vi.fn();
    const onRevealFile = vi.fn();
    const onCopyText = vi.fn();
    const onOpenExternalUrl = vi.fn();

    await using screen = await render(
      <ThreadDetailsArtifactsView
        artifacts={artifacts}
        environmentId={null}
        canRevealInFolder
        resolveFileExistence={(fullPath) =>
          fullPath.includes("deleted-report.html") ? "missing" : "exists"
        }
        onOpenAll={onOpenAll}
        onOpenFile={onOpenFile}
        onRevealFile={onRevealFile}
        onCopyText={onCopyText}
        onOpenExternalUrl={onOpenExternalUrl}
        onJumpToMessage={vi.fn()}
      />,
    );

    // Defaults to the latest turn (run-2) when multiple turns have artifacts.
    const scopeGroup = screen.getByRole("group", { name: "Artifact turn scope" });
    await expect.element(screen.getByText("deleted-report.html")).toBeVisible();
    await expect.element(screen.getByText("v17.png")).not.toBeInTheDocument();

    // Switching to All reveals artifacts from earlier turns as well.
    await scopeGroup.getByRole("button", { name: /^All/ }).click();
    await expect.element(screen.getByText("v17.png").first()).toBeVisible();
    await expect.element(screen.getByText("App.tsx")).toBeVisible();
    await expect.element(screen.getByText("Qingzhou v2 Release")).toBeVisible();

    const imageRow = screen.getByRole("listitem").filter({ has: page.getByText("v17.png") });
    await imageRow.getByText("v17.png").click();
    expect(onOpenFile).toHaveBeenCalledWith({
      fullPath: "D:\\T3codeWorkspace\\验收截图\\动态App\\v17.png",
      relativePath: null,
      kind: "image",
      line: undefined,
    });

    await imageRow.getByRole("button", { name: "Reveal in folder" }).click({ force: true });
    expect(onRevealFile).toHaveBeenCalledWith("D:\\T3codeWorkspace\\验收截图\\动态App\\v17.png");

    await imageRow.getByRole("button", { name: "Copy path" }).click({ force: true });
    expect(onCopyText).toHaveBeenCalledWith("D:\\T3codeWorkspace\\验收截图\\动态App\\v17.png");

    const missingRow = screen
      .getByRole("listitem")
      .filter({ has: page.getByText("deleted-report.html") });
    await expect.element(missingRow.getByText("File removed")).toBeVisible();
    await expect
      .element(missingRow.getByRole("button", { name: "Reveal in folder" }))
      .not.toBeInTheDocument();

    await screen.getByText("Qingzhou v2 Release").click();
    expect(onOpenExternalUrl).toHaveBeenCalledWith(
      "https://github.com/sjtonghero-collab/qingzhou/releases/tag/v2",
    );

    await screen.getByRole("button", { name: "Open artifact list" }).click();
    expect(onOpenAll).toHaveBeenCalledTimes(1);

    const filterGroup = screen.getByRole("group", { name: "Filter artifacts" });
    await filterGroup.getByRole("button", { name: /^Links/ }).click();
    await expect.element(screen.getByText("Qingzhou v2 Release")).toBeVisible();
    await expect.element(screen.getByText("v17.png")).not.toBeInTheDocument();

    await filterGroup.getByRole("button", { name: /^Images/ }).click();
    await expect.element(screen.getByText("v17.png").first()).toBeVisible();
    await expect.element(screen.getByText("Qingzhou v2 Release")).not.toBeInTheDocument();
  });

  it("keeps fixed 280px empty panel height when the thread has no artifacts", async () => {
    const onOpenAll = vi.fn();
    await using screen = await render(
      <ThreadDetailsArtifactsView
        artifacts={makeEmptyArtifacts()}
        environmentId={null}
        canRevealInFolder={false}
        resolveFileExistence={() => "exists"}
        onOpenAll={onOpenAll}
        onOpenFile={vi.fn()}
        onRevealFile={vi.fn()}
        onCopyText={vi.fn()}
        onOpenExternalUrl={vi.fn()}
        onJumpToMessage={vi.fn()}
      />,
    );

    await expect.element(screen.getByText("No artifacts in this conversation yet")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "None" })).toBeVisible();
    const fixedContainer = screen.container.querySelector("[data-fixed-artifact-panel='true']");
    expect(fixedContainer).not.toBeNull();
    expect(fixedContainer?.getBoundingClientRect().height).toBe(280);
    await screen.getByRole("button", { name: "None" }).click();
    expect(onOpenAll).toHaveBeenCalledTimes(1);
  });
});
