import { useRouter } from "@tanstack/react-router";
import {
  type AssetResource,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  MessageId,
  type EditorId,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { htmlRenderFileName, type HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import { T, useGT, Var } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  FileCodeIcon,
  FileIcon,
  FileTextIcon,
  FolderOpenIcon,
  GlobeIcon,
  GripVerticalIcon,
  ImageIcon,
  LayersIcon,
  Maximize2Icon,
  MessageSquareIcon,
  PackageIcon,
  PaperclipIcon,
} from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { isElectron } from "~/env";
import { useOpenInPreferredEditor } from "~/editorPreferences";
import { FileMetadataThreadContext } from "~/hooks/FileMetadataThreadProvider";
import { getFileMetadataQueryAtom } from "~/hooks/useFileMetadata";
import { assistantCitationNavigation } from "~/lib/assistantCitationNavigation";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  useQuietThreadShell,
  useServerConfigs,
  useThreadCheckpointSummaries,
  useTimelineVisibleTurnItems,
} from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  COMPOSER_ARTIFACT_IMAGE_DRAG_TYPE,
  COMPOSER_MENTION_DRAG_TYPE,
  encodeArtifactImageDragPayload,
} from "../chat/composerMentionDrag";
import {
  attachFilesToThreadComposer,
  fetchImageUrlAsFile,
  insertTextIntoThreadComposer,
} from "../chat/composerQuickInsert";
import { openExpandedImagePreview } from "../chat/ExpandedImageDialog";
import { HtmlRenderDialog } from "../chat/HtmlRenderDialog";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { workspaceAssetResource } from "../files/filePreviewMode";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { type ArtifactFileExistence, type ArtifactOpenFileRequest } from "./ArtifactWallPanel";
import {
  extractThreadArtifacts,
  type ArtifactFileKind,
  type ThreadArtifactsResult,
} from "./extractThreadArtifacts";

type InlineArtifactFilter = "all" | "images" | "pages" | "files" | "links";
type InlineArtifactScope = "latest" | "all";

export interface InlineHtmlRenderArtifact {
  readonly id: string;
  readonly htmlRender: HtmlRenderReference;
  readonly runId: string | null;
}

function resolveArtifactRuns(
  artifacts: ThreadArtifactsResult,
  htmlRenders: ReadonlyArray<InlineHtmlRenderArtifact>,
  preferredLatestRunId?: string | null,
): {
  readonly latestRunId: string | null;
  readonly hasMultipleTurns: boolean;
} {
  const orderedRunIds: string[] = [];
  const seen = new Set<string>();
  const record = (runId: string | null | undefined) => {
    if (!runId || seen.has(runId)) return;
    seen.add(runId);
    orderedRunIds.push(runId);
  };
  for (const item of htmlRenders) record(item.runId);
  for (const item of artifacts.turnSummaries) record(item.runId);
  for (const item of artifacts.generatedFiles) record(item.runId);
  for (const item of artifacts.changedFiles) record(item.runId);
  for (const item of artifacts.externalLinks) record(item.runId);

  let latestRunId: string | null = null;
  if (preferredLatestRunId && seen.has(preferredLatestRunId)) {
    latestRunId = preferredLatestRunId;
  } else {
    let highestTurnNumber = -1;
    for (const summary of artifacts.turnSummaries) {
      if (summary.runId && summary.turnNumber > highestTurnNumber) {
        highestTurnNumber = summary.turnNumber;
        latestRunId = summary.runId;
      }
    }
    if (latestRunId === null) {
      latestRunId = orderedRunIds[0] ?? null;
    }
  }

  return {
    latestRunId,
    hasMultipleTurns: orderedRunIds.length >= 2,
  };
}

function filterArtifactsByRun(
  artifacts: ThreadArtifactsResult,
  runId: string,
): ThreadArtifactsResult {
  const generatedFiles = artifacts.generatedFiles.filter((file) => file.runId === runId);
  const changedFiles = artifacts.changedFiles.filter((file) => file.runId === runId);
  const externalLinks = artifacts.externalLinks.filter((link) => link.runId === runId);
  const turnSummaries = artifacts.turnSummaries.filter((summary) => summary.runId === runId);
  return {
    generatedFiles,
    changedFiles,
    externalLinks,
    turnSummaries,
    totalCount:
      generatedFiles.length + changedFiles.length + externalLinks.length + turnSummaries.length,
    truncated: artifacts.truncated,
  };
}

type InlineFileArtifactEntry = {
  readonly key: string;
  readonly category: "generated" | "changed";
  readonly title: string;
  readonly subtitle: string;
  readonly fullPath: string;
  readonly relativePath: string | null;
  readonly kind: ArtifactFileKind;
  readonly line?: number | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
};

type InlineArtifactEntry =
  | InlineFileArtifactEntry
  | {
      readonly key: string;
      readonly category: "html-render";
      readonly title: string;
      readonly subtitle: string;
      readonly htmlRender: HtmlRenderReference;
    }
  | {
      readonly key: string;
      readonly category: "link";
      readonly title: string;
      readonly subtitle: string;
      readonly url: string;
    }
  | {
      readonly key: string;
      readonly category: "summary";
      readonly title: string;
      readonly subtitle: string;
      readonly messageId: string;
      readonly quote: string;
      readonly copyText: string;
    };

type InlineImageEntry = InlineFileArtifactEntry & {
  readonly kind: "image";
};

function collectInlineArtifacts(
  artifacts: ThreadArtifactsResult,
  htmlRenders: ReadonlyArray<InlineHtmlRenderArtifact>,
) {
  const images: InlineImageEntry[] = [];
  const pages: Array<
    Extract<InlineArtifactEntry, { category: "html-render" }> | InlineFileArtifactEntry
  > = [];
  const files: Array<Extract<InlineArtifactEntry, { category: "generated" | "changed" }>> = [];
  const links: Array<Extract<InlineArtifactEntry, { category: "link" }>> = [];
  const summaries: Array<Extract<InlineArtifactEntry, { category: "summary" }>> = [];

  for (const item of htmlRenders) {
    pages.push({
      key: item.id,
      category: "html-render",
      title: item.htmlRender.title,
      subtitle: "HTML",
      htmlRender: item.htmlRender,
    });
  }

  for (const file of artifacts.generatedFiles) {
    const entry = {
      key: file.id,
      category: "generated" as const,
      title: file.fileName,
      subtitle: file.directory || file.path,
      fullPath: file.fullPath,
      relativePath: file.relativePath,
      kind: file.kind,
      line: file.line,
    };
    if (file.kind === "image") {
      images.push(entry as InlineImageEntry);
    } else if (file.kind === "web") {
      pages.push(entry);
    } else {
      files.push(entry);
    }
  }

  for (const file of artifacts.changedFiles) {
    files.push({
      key: file.id,
      category: "changed",
      title: file.fileName,
      subtitle: file.directory || file.path,
      fullPath: file.fullPath,
      relativePath: file.relativePath,
      kind: "file",
      additions: file.additions,
      deletions: file.deletions,
    });
  }

  for (const link of artifacts.externalLinks) {
    links.push({
      key: link.id,
      category: "link",
      title: link.label ?? link.host,
      subtitle: link.host,
      url: link.url,
    });
  }

  for (const item of artifacts.turnSummaries) {
    summaries.push({
      key: item.id,
      category: "summary",
      title: item.summary,
      subtitle: `#${item.turnNumber}`,
      messageId: item.messageId,
      quote: item.quote,
      copyText: item.summary,
    });
  }

  return { images, pages, files, links, summaries };
}

function useInlineFileExistence(
  environmentId: EnvironmentId | null,
  fullPath: string,
  workspaceRoot: string | undefined,
  resolveOverride?: (fullPath: string) => ArtifactFileExistence,
): ArtifactFileExistence {
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const threadRef = useContext(FileMetadataThreadContext);
  const queryAtom =
    resolveOverride === undefined && environmentId !== null && canRead
      ? getFileMetadataQueryAtom(environmentId, fullPath, workspaceRoot, threadRef)
      : null;
  const query = useEnvironmentQuery(queryAtom);

  if (resolveOverride !== undefined) {
    return resolveOverride(fullPath);
  }
  if (queryAtom === null) {
    return "exists";
  }
  if (query.data !== null) {
    return "exists";
  }
  return query.isSuccess ? "missing" : "loading";
}

function useImageAssetUrl(
  environmentId: EnvironmentId | null,
  threadRef: ScopedThreadRef | null | undefined,
  workspaceRoot: string | undefined,
  fullPath: string,
  missing: boolean,
): string | null {
  const resource: AssetResource | null =
    !missing && threadRef && environmentId !== null
      ? workspaceRoot
        ? workspaceAssetResource({
            kind: "media-file",
            threadRef,
            draft: false,
            workspaceRoot,
            absolutePath: fullPath,
          })
        : {
            _tag: "media-file",
            threadId: threadRef.threadId,
            path: fullPath,
          }
      : null;
  const assetUrl = useAssetUrlState(environmentId, resource);
  return !missing && assetUrl._tag === "Success" ? assetUrl.url : null;
}

function InlineFileIconBadge(props: {
  readonly category: "generated" | "changed" | "link" | "summary" | "html-render";
  readonly kind?: ArtifactFileKind | undefined;
}) {
  if (props.category === "html-render") {
    return (
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-warning/15 text-warning">
        <LayersIcon aria-hidden className="size-3" />
      </span>
    );
  }
  if (props.category === "link") {
    return (
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-info/15 text-info">
        <GlobeIcon aria-hidden className="size-3" />
      </span>
    );
  }
  if (props.category === "summary") {
    return (
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <MessageSquareIcon aria-hidden className="size-3" />
      </span>
    );
  }
  if (props.category === "changed") {
    return (
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <FileCodeIcon aria-hidden className="size-3" />
      </span>
    );
  }
  switch (props.kind) {
    case "image":
      return (
        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-info/15 text-info">
          <ImageIcon aria-hidden className="size-3" />
        </span>
      );
    case "web":
      return (
        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-success/15 text-success">
          <GlobeIcon aria-hidden className="size-3" />
        </span>
      );
    case "document":
      return (
        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-warning/15 text-warning">
          <FileTextIcon aria-hidden className="size-3" />
        </span>
      );
    case "package":
      return (
        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
          <PackageIcon aria-hidden className="size-3" />
        </span>
      );
    default:
      return (
        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <FileIcon aria-hidden className="size-3" />
        </span>
      );
  }
}

function HeroArtifactImageCard(props: {
  readonly entry: InlineImageEntry;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly workspaceRoot?: string | undefined;
  readonly canRevealInFolder: boolean;
  readonly resolveFileExistence?: ((fullPath: string) => ArtifactFileExistence) | undefined;
  readonly onPreviewImage?: ((src: string | null, entry: InlineImageEntry) => void) | undefined;
  readonly onOpenFile: (request: ArtifactOpenFileRequest) => void;
  readonly onAttachImage?: ((src: string | null, entry: InlineImageEntry) => void) | undefined;
  readonly onRevealFile: (fullPath: string) => void;
}) {
  const gt = useGT();
  const { entry } = props;
  const [imageError, setImageError] = useState(false);
  const existence = useInlineFileExistence(
    props.environmentId,
    entry.fullPath,
    props.workspaceRoot,
    props.resolveFileExistence,
  );
  const missing = existence === "missing";
  const resolvedUrl = useImageAssetUrl(
    props.environmentId,
    props.threadRef,
    props.workspaceRoot,
    entry.fullPath,
    missing,
  );
  const thumbnailSrc = !imageError ? resolvedUrl : null;
  const fallbackMention = serializeComposerFileLink(entry.relativePath ?? entry.fullPath);

  const handleOpenPreview = () => {
    if (missing) return;
    if (props.onPreviewImage && thumbnailSrc) {
      props.onPreviewImage(thumbnailSrc, entry);
      return;
    }
    props.onOpenFile({
      fullPath: entry.fullPath,
      relativePath: entry.relativePath,
      kind: entry.kind,
      line: entry.line,
    });
  };

  return (
    <div
      data-artifact-hero-card={entry.key}
      draggable={!missing}
      onDragStart={(event) => {
        if (missing) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = "copyMove";
        if (thumbnailSrc) {
          event.dataTransfer.setData(
            COMPOSER_ARTIFACT_IMAGE_DRAG_TYPE,
            encodeArtifactImageDragPayload({
              url: thumbnailSrc,
              name: entry.title,
              fallbackMention,
            }),
          );
        } else {
          event.dataTransfer.setData(COMPOSER_MENTION_DRAG_TYPE, fallbackMention);
        }
        event.dataTransfer.setData("text/plain", fallbackMention);
      }}
      className={cn(
        "group/hero shrink-0 overflow-hidden rounded-lg border border-border/80 bg-background/85",
        !missing && "cursor-grab active:cursor-grabbing",
      )}
    >
      <button
        type="button"
        disabled={missing}
        onClick={handleOpenPreview}
        aria-label={gt("Preview {name}", { name: entry.title })}
        className={cn(
          "relative flex h-22 w-full cursor-pointer items-center justify-center overflow-hidden bg-muted/40 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          missing && "cursor-not-allowed opacity-60",
        )}
      >
        {thumbnailSrc ? (
          <img
            src={thumbnailSrc}
            alt={entry.title}
            draggable={false}
            className="size-full object-cover transition-transform duration-200 group-hover/hero:scale-[1.03]"
            onError={() => setImageError(true)}
          />
        ) : (
          <div className="flex size-full items-center justify-center bg-gradient-to-br from-info/15 via-muted/40 to-card">
            <ImageIcon aria-hidden className="size-6 text-info/70" />
          </div>
        )}
        {!missing ? (
          <span className="pointer-events-none absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded bg-black/55 px-1.5 py-0.5 text-3xs font-medium text-white opacity-0 transition-opacity group-hover/hero:opacity-100">
            <Maximize2Icon aria-hidden className="size-2.5" />
            <span>{gt("Expand / Annotate")}</span>
          </span>
        ) : null}
      </button>

      <div className="flex items-center justify-between gap-1.5 px-2 py-1.5">
        <div className="min-w-0 flex-1">
          <div
            className={cn(
              "truncate text-xs font-medium leading-4",
              missing ? "text-muted-foreground line-through" : "text-foreground",
            )}
          >
            {entry.title}
          </div>
          {missing ? (
            <span className="text-3xs font-medium text-destructive">
              <T>File removed</T>
            </span>
          ) : null}
        </div>
        {!missing ? (
          <div className="flex shrink-0 items-center gap-1">
            {props.onAttachImage ? (
              <button
                type="button"
                onClick={() => props.onAttachImage?.(thumbnailSrc, entry)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-foreground px-2 py-0.5 text-3xs font-medium text-background transition-opacity hover:opacity-90"
              >
                <PaperclipIcon aria-hidden className="size-2.5" />
                <span>{gt("Attach to chat")}</span>
              </button>
            ) : null}
            {props.canRevealInFolder ? (
              <SharedTooltipTrigger
                label={gt("Reveal in folder")}
                side="left"
                render={
                  <button
                    type="button"
                    aria-label={gt("Reveal in folder")}
                    onClick={() => props.onRevealFile(entry.fullPath)}
                    className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md border border-border/70 bg-secondary/70 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                  />
                }
              >
                <FolderOpenIcon aria-hidden className="size-3" />
              </SharedTooltipTrigger>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function InlineArtifactImageRow(props: {
  readonly entry: InlineImageEntry;
  readonly selected: boolean;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly workspaceRoot?: string | undefined;
  readonly canRevealInFolder: boolean;
  readonly copied: boolean;
  readonly resolveFileExistence?: ((fullPath: string) => ArtifactFileExistence) | undefined;
  readonly onSelect: () => void;
  readonly onPreviewImage?: ((src: string | null, entry: InlineImageEntry) => void) | undefined;
  readonly onOpenFile: (request: ArtifactOpenFileRequest) => void;
  readonly onRevealFile: (fullPath: string) => void;
  readonly onCopy: (key: string, value: string) => void;
}) {
  const gt = useGT();
  const { entry } = props;
  const existence = useInlineFileExistence(
    props.environmentId,
    entry.fullPath,
    props.workspaceRoot,
    props.resolveFileExistence,
  );
  const missing = existence === "missing";
  const thumbnailSrc = useImageAssetUrl(
    props.environmentId,
    props.threadRef,
    props.workspaceRoot,
    entry.fullPath,
    missing,
  );
  const fallbackMention = serializeComposerFileLink(entry.relativePath ?? entry.fullPath);

  return (
    <li
      draggable={!missing}
      onDragStart={(event) => {
        if (missing) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = "copyMove";
        if (thumbnailSrc) {
          event.dataTransfer.setData(
            COMPOSER_ARTIFACT_IMAGE_DRAG_TYPE,
            encodeArtifactImageDragPayload({
              url: thumbnailSrc,
              name: entry.title,
              fallbackMention,
            }),
          );
        } else {
          event.dataTransfer.setData(COMPOSER_MENTION_DRAG_TYPE, fallbackMention);
        }
        event.dataTransfer.setData("text/plain", fallbackMention);
      }}
      className={cn(
        "group relative flex items-center gap-1.5 rounded-md px-1 py-1 transition-colors",
        props.selected ? "bg-info/12" : "hover:bg-muted/50",
        !missing && "cursor-grab active:cursor-grabbing",
      )}
    >
      <GripVerticalIcon
        aria-hidden
        className="size-3 shrink-0 text-muted-foreground/45 group-hover:text-muted-foreground"
      />
      <button
        type="button"
        disabled={missing}
        onClick={() => {
          props.onSelect();
          if (props.onPreviewImage && thumbnailSrc && props.selected) {
            props.onPreviewImage(thumbnailSrc, entry);
          } else if (!props.onPreviewImage) {
            props.onOpenFile({
              fullPath: entry.fullPath,
              relativePath: entry.relativePath,
              kind: entry.kind,
              line: entry.line,
            });
          }
        }}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none disabled:cursor-not-allowed disabled:opacity-60"
      >
        {thumbnailSrc ? (
          <img
            src={thumbnailSrc}
            alt=""
            draggable={false}
            className="size-5 shrink-0 rounded object-cover ring-1 ring-border/70"
          />
        ) : (
          <InlineFileIconBadge category="generated" kind="image" />
        )}
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-xs leading-4",
            missing ? "text-muted-foreground line-through" : "text-foreground/90",
          )}
        >
          {entry.title}
        </span>
      </button>

      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        {props.canRevealInFolder && !missing ? (
          <SharedTooltipTrigger
            label={gt("Reveal in folder")}
            side="left"
            render={
              <button
                type="button"
                aria-label={gt("Reveal in folder")}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={(event) => {
                  event.stopPropagation();
                  props.onRevealFile(entry.fullPath);
                }}
              />
            }
          >
            <FolderOpenIcon aria-hidden className="size-3" />
          </SharedTooltipTrigger>
        ) : null}
        <SharedTooltipTrigger
          label={props.copied ? gt("Copied") : gt("Copy path")}
          side="left"
          render={
            <button
              type="button"
              aria-label={gt("Copy path")}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={(event) => {
                event.stopPropagation();
                props.onCopy(entry.key, entry.fullPath);
              }}
            />
          }
        >
          {props.copied ? (
            <CheckIcon aria-hidden className="size-3 text-success" />
          ) : (
            <CopyIcon aria-hidden className="size-3" />
          )}
        </SharedTooltipTrigger>
      </div>
    </li>
  );
}

function InlineArtifactFileRow(props: {
  readonly entry: Extract<InlineArtifactEntry, { category: "generated" | "changed" }>;
  readonly environmentId: EnvironmentId | null;
  readonly workspaceRoot?: string | undefined;
  readonly canRevealInFolder: boolean;
  readonly copied: boolean;
  readonly resolveFileExistence?: ((fullPath: string) => ArtifactFileExistence) | undefined;
  readonly onOpenFile: (request: ArtifactOpenFileRequest) => void;
  readonly onRevealFile: (fullPath: string) => void;
  readonly onCopy: (key: string, value: string) => void;
}) {
  const gt = useGT();
  const { entry } = props;
  const existence = useInlineFileExistence(
    props.environmentId,
    entry.fullPath,
    props.workspaceRoot,
    props.resolveFileExistence,
  );
  const missing = existence === "missing";
  const mentionText = serializeComposerFileLink(entry.relativePath ?? entry.fullPath);

  return (
    <li
      draggable={!missing}
      onDragStart={(event) => {
        if (missing) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = "copyMove";
        event.dataTransfer.setData(COMPOSER_MENTION_DRAG_TYPE, mentionText);
        event.dataTransfer.setData("text/plain", mentionText);
      }}
      className={cn(
        "group relative flex items-center gap-1.5 rounded-md px-1 py-1 hover:bg-muted/50",
        !missing && "cursor-grab active:cursor-grabbing",
      )}
    >
      <GripVerticalIcon
        aria-hidden
        className="size-3 shrink-0 text-muted-foreground/45 group-hover:text-muted-foreground"
      />
      <SharedTooltipTrigger
        label={missing ? gt("File removed") : entry.fullPath}
        variant={missing ? "default" : "code"}
        side="left"
        render={
          <button
            type="button"
            disabled={missing}
            onClick={() =>
              props.onOpenFile({
                fullPath: entry.fullPath,
                relativePath: entry.relativePath,
                kind: entry.kind,
                line: entry.line,
              })
            }
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />
        }
      >
        <InlineFileIconBadge category={entry.category} kind={entry.kind} />
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-xs font-medium leading-4",
              missing ? "text-muted-foreground line-through" : "text-foreground/90",
            )}
          >
            {entry.title}
          </span>
          {missing ? (
            <span className="shrink-0 rounded bg-destructive/15 px-1 py-0.5 text-3xs font-medium leading-none text-destructive">
              <T>File removed</T>
            </span>
          ) : entry.additions !== undefined &&
            entry.deletions !== undefined &&
            (entry.additions > 0 || entry.deletions > 0) ? (
            <span className="flex shrink-0 items-center gap-1 font-mono text-3xs tabular-nums">
              {entry.additions > 0 ? (
                <span className="text-diff-addition-foreground">+{entry.additions}</span>
              ) : null}
              {entry.deletions > 0 ? (
                <span className="text-diff-deletion-foreground">-{entry.deletions}</span>
              ) : null}
            </span>
          ) : null}
        </span>
      </SharedTooltipTrigger>

      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        {props.canRevealInFolder && !missing ? (
          <SharedTooltipTrigger
            label={gt("Reveal in folder")}
            side="left"
            render={
              <button
                type="button"
                aria-label={gt("Reveal in folder")}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={(event) => {
                  event.stopPropagation();
                  props.onRevealFile(entry.fullPath);
                }}
              />
            }
          >
            <FolderOpenIcon aria-hidden className="size-3" />
          </SharedTooltipTrigger>
        ) : null}
        <SharedTooltipTrigger
          label={props.copied ? gt("Copied") : gt("Copy path")}
          side="left"
          render={
            <button
              type="button"
              aria-label={gt("Copy path")}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={(event) => {
                event.stopPropagation();
                props.onCopy(entry.key, entry.fullPath);
              }}
            />
          }
        >
          {props.copied ? (
            <CheckIcon aria-hidden className="size-3 text-success" />
          ) : (
            <CopyIcon aria-hidden className="size-3" />
          )}
        </SharedTooltipTrigger>
      </div>
    </li>
  );
}

interface ThreadDetailsArtifactsViewProps {
  readonly artifacts: ThreadArtifactsResult;
  readonly htmlRenders?: ReadonlyArray<InlineHtmlRenderArtifact> | undefined;
  readonly latestRunId?: string | null | undefined;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly workspaceRoot?: string | undefined;
  readonly canRevealInFolder: boolean;
  readonly resolveFileExistence?: ((fullPath: string) => ArtifactFileExistence) | undefined;
  readonly onOpenAll: () => void;
  readonly onOpenFile: (request: ArtifactOpenFileRequest) => void;
  readonly onOpenHtmlRender?: ((htmlRender: HtmlRenderReference) => void) | undefined;
  readonly onPreviewImage?: ((src: string | null, entry: InlineImageEntry) => void) | undefined;
  readonly onAttachImage?: ((src: string | null, entry: InlineImageEntry) => void) | undefined;
  readonly onRevealFile: (fullPath: string) => void;
  readonly onCopyText: (value: string) => void;
  readonly onOpenExternalUrl: (url: string) => void;
  readonly onJumpToMessage: (messageId: string, quote: string) => void;
}

export function ThreadDetailsArtifactsView(props: ThreadDetailsArtifactsViewProps) {
  const gt = useGT();
  const [scope, setScope] = useState<InlineArtifactScope>("latest");
  const [filter, setFilter] = useState<InlineArtifactFilter>("all");
  const [selectedImageKey, setSelectedImageKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const allHtmlRenders = props.htmlRenders ?? [];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the temporary copy confirmation timeout on unmount
  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const handleCopy = (key: string, value: string) => {
    props.onCopyText(value);
    setCopiedKey(key);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedKey((current) => (current === key ? null : current));
    }, 1500);
  };

  const totalCount = props.artifacts.totalCount + allHtmlRenders.length;
  const { latestRunId, hasMultipleTurns } = resolveArtifactRuns(
    props.artifacts,
    allHtmlRenders,
    props.latestRunId,
  );
  const latestTurnArtifacts =
    hasMultipleTurns && latestRunId !== null
      ? filterArtifactsByRun(props.artifacts, latestRunId)
      : props.artifacts;
  const latestTurnHtmlRenders =
    hasMultipleTurns && latestRunId !== null
      ? allHtmlRenders.filter((item) => item.runId === latestRunId)
      : allHtmlRenders;
  const latestTotalCount = latestTurnArtifacts.totalCount + latestTurnHtmlRenders.length;
  const activeScope: InlineArtifactScope = hasMultipleTurns && latestTotalCount > 0 ? scope : "all";
  const scopedArtifacts = activeScope === "latest" ? latestTurnArtifacts : props.artifacts;
  const scopedHtmlRenders = activeScope === "latest" ? latestTurnHtmlRenders : allHtmlRenders;

  const { images, pages, files, links, summaries } = collectInlineArtifacts(
    scopedArtifacts,
    scopedHtmlRenders,
  );
  const scopedCount = scopedArtifacts.totalCount + scopedHtmlRenders.length;

  const filterPills: Array<{ id: InlineArtifactFilter; label: string; count: number }> = [
    { id: "all", label: gt("All"), count: scopedCount },
    ...(images.length > 0
      ? [{ id: "images" as const, label: gt("Images"), count: images.length }]
      : []),
    ...(pages.length > 0
      ? [{ id: "pages" as const, label: gt("Pages"), count: pages.length }]
      : []),
    ...(files.length > 0
      ? [{ id: "files" as const, label: gt("Files"), count: files.length }]
      : []),
    ...(links.length > 0
      ? [{ id: "links" as const, label: gt("Links"), count: links.length }]
      : []),
  ];

  const activeFilter: InlineArtifactFilter = filterPills.some((pill) => pill.id === filter)
    ? filter
    : "all";

  const showHeroImage = (activeFilter === "all" || activeFilter === "images") && images.length > 0;
  const selectedHeroImage = showHeroImage
    ? (images.find((item) => item.key === selectedImageKey) ?? images[0] ?? null)
    : null;

  let listEntries: InlineArtifactEntry[] = [];
  if (activeFilter === "images") {
    listEntries = images;
  } else if (activeFilter === "pages") {
    listEntries = pages;
  } else if (activeFilter === "files") {
    listEntries = files;
  } else if (activeFilter === "links") {
    listEntries = links;
  } else {
    const combined: InlineArtifactEntry[] = [...images, ...pages, ...files, ...links];
    if (combined.length === 0) {
      combined.push(...summaries);
    }
    listEntries = combined;
  }

  return (
    <ThreadDetailsSection
      headingId="thread-details-artifacts"
      title={gt("Artifacts")}
      icon={<LayersIcon className="size-3" />}
      actions={
        <div className="flex items-center gap-1">
          {hasMultipleTurns && latestTotalCount > 0 ? (
            <div
              role="group"
              aria-label={gt("Artifact turn scope")}
              className="inline-flex items-center rounded-md border border-border/75 bg-muted/40 p-0.5"
            >
              <button
                type="button"
                aria-pressed={activeScope === "latest"}
                className={cn(
                  "cursor-pointer rounded px-1.5 py-0.5 text-3xs font-medium leading-none transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  activeScope === "latest"
                    ? "bg-info/15 text-info"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => setScope("latest")}
              >
                <T>
                  This turn <Var>{latestTotalCount}</Var>
                </T>
              </button>
              <button
                type="button"
                aria-pressed={activeScope === "all"}
                className={cn(
                  "cursor-pointer rounded px-1.5 py-0.5 text-3xs font-medium leading-none transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  activeScope === "all"
                    ? "bg-info/15 text-info"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => setScope("all")}
              >
                <T>
                  All <Var>{totalCount}</Var>
                </T>
              </button>
            </div>
          ) : null}
          <ThreadDetailsControl size="xs" variant="ghost" part="meta" onClick={props.onOpenAll}>
            <span>
              {totalCount > 0 ? (
                <T>
                  View all (<Var>{totalCount}</Var>)
                </T>
              ) : (
                <T>None</T>
              )}
            </span>
            <ChevronRightIcon aria-hidden className="size-3.5" />
          </ThreadDetailsControl>
        </div>
      }
    >
      {/* Fixed 280px height keeps the Global To-dos panel below anchored at a consistent visual position. */}
      <div
        data-fixed-artifact-panel="true"
        style={{ height: 280 }}
        className="flex h-[280px] flex-col gap-1.5 px-1 pb-1"
      >
        {totalCount === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border/70 bg-muted/20 px-3 text-center">
            <LayersIcon aria-hidden className="size-5 text-muted-foreground/45" />
            <p className="text-xs text-muted-foreground">
              <T>No artifacts in this conversation yet</T>
            </p>
          </div>
        ) : (
          <>
            {filterPills.length > 2 ? (
              <div
                role="group"
                aria-label={gt("Filter artifacts")}
                className="flex shrink-0 flex-wrap gap-1 px-0.5"
              >
                {filterPills.map((pill) => {
                  const active = pill.id === activeFilter;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      aria-pressed={active}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        active
                          ? "bg-info/15 text-info"
                          : "bg-muted/55 text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                      onClick={() => setFilter(pill.id)}
                    >
                      <span>{pill.label}</span>
                      <span className="font-mono text-3xs tabular-nums opacity-80">
                        {pill.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {selectedHeroImage ? (
              <HeroArtifactImageCard
                entry={selectedHeroImage}
                threadRef={props.threadRef}
                environmentId={props.environmentId}
                workspaceRoot={props.workspaceRoot}
                canRevealInFolder={props.canRevealInFolder}
                resolveFileExistence={props.resolveFileExistence}
                onPreviewImage={props.onPreviewImage}
                onOpenFile={props.onOpenFile}
                onAttachImage={props.onAttachImage}
                onRevealFile={props.onRevealFile}
              />
            ) : null}

            <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
              <ul className="m-0 list-none space-y-0.5 p-0">
                {listEntries.map((entry) => {
                  const copied = copiedKey === entry.key;

                  if (entry.category === "generated" && entry.kind === "image") {
                    return (
                      <InlineArtifactImageRow
                        key={entry.key}
                        entry={entry as InlineImageEntry}
                        selected={selectedHeroImage?.key === entry.key}
                        threadRef={props.threadRef}
                        environmentId={props.environmentId}
                        workspaceRoot={props.workspaceRoot}
                        canRevealInFolder={props.canRevealInFolder}
                        copied={copied}
                        resolveFileExistence={props.resolveFileExistence}
                        onSelect={() => setSelectedImageKey(entry.key)}
                        onPreviewImage={props.onPreviewImage}
                        onOpenFile={props.onOpenFile}
                        onRevealFile={props.onRevealFile}
                        onCopy={handleCopy}
                      />
                    );
                  }

                  if (entry.category === "html-render") {
                    return (
                      <li
                        key={entry.key}
                        className="group relative flex items-center gap-1.5 rounded-md px-1 py-1 hover:bg-muted/50"
                      >
                        <button
                          type="button"
                          onClick={() => props.onOpenHtmlRender?.(entry.htmlRender)}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none"
                        >
                          <InlineFileIconBadge category="html-render" />
                          <span className="min-w-0 flex-1 truncate text-xs font-medium leading-4 text-foreground/90">
                            {entry.title}
                          </span>
                          <span className="shrink-0 rounded bg-warning/15 px-1 py-0.5 font-mono text-3xs text-warning">
                            HTML
                          </span>
                        </button>
                      </li>
                    );
                  }

                  if (entry.category === "generated" || entry.category === "changed") {
                    return (
                      <InlineArtifactFileRow
                        key={entry.key}
                        entry={entry}
                        environmentId={props.environmentId}
                        workspaceRoot={props.workspaceRoot}
                        canRevealInFolder={props.canRevealInFolder}
                        copied={copied}
                        resolveFileExistence={props.resolveFileExistence}
                        onOpenFile={props.onOpenFile}
                        onRevealFile={props.onRevealFile}
                        onCopy={handleCopy}
                      />
                    );
                  }

                  if (entry.category === "link") {
                    return (
                      <li
                        key={entry.key}
                        className="group relative flex items-center gap-1.5 rounded-md px-1 py-1 hover:bg-muted/50"
                      >
                        <SharedTooltipTrigger
                          label={entry.url}
                          variant="code"
                          side="left"
                          render={
                            <button
                              type="button"
                              onClick={() => props.onOpenExternalUrl(entry.url)}
                              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none"
                            />
                          }
                        >
                          <InlineFileIconBadge category="link" />
                          <span className="min-w-0 flex-1 truncate text-xs font-medium leading-4 text-foreground/90">
                            {entry.title}
                          </span>
                        </SharedTooltipTrigger>
                        <SharedTooltipTrigger
                          label={copied ? gt("Copied") : gt("Copy link")}
                          side="left"
                          render={
                            <button
                              type="button"
                              aria-label={gt("Copy link")}
                              className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground group-hover:opacity-100"
                              onClick={() => handleCopy(entry.key, entry.url)}
                            />
                          }
                        >
                          {copied ? (
                            <CheckIcon aria-hidden className="size-3 text-success" />
                          ) : (
                            <CopyIcon aria-hidden className="size-3" />
                          )}
                        </SharedTooltipTrigger>
                      </li>
                    );
                  }

                  if (entry.category !== "summary") return null;

                  return (
                    <li
                      key={entry.key}
                      className="group relative flex items-center gap-1.5 rounded-md px-1 py-1 hover:bg-muted/50"
                    >
                      <button
                        type="button"
                        onClick={() => props.onJumpToMessage(entry.messageId, entry.quote)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none"
                      >
                        <InlineFileIconBadge category="summary" />
                        <span className="min-w-0 flex-1 truncate text-xs leading-4 text-foreground/85">
                          {entry.title}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          </>
        )}
      </div>
    </ThreadDetailsSection>
  );
}

function ArtifactHtmlRenderModal(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly htmlRender: HtmlRenderReference;
  readonly onClose: () => void;
}) {
  const resource = {
    _tag: "attachment" as const,
    attachmentId: props.htmlRender.attachmentId,
    fileName: htmlRenderFileName(props.htmlRender.title),
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  const assetUrl = useLongLivedAssetUrl(props.environmentId, resource);
  if (assetUrl._tag !== "Success") return null;
  return (
    <HtmlRenderDialog
      src={assetUrl.url}
      htmlRender={props.htmlRender}
      threadRef={props.threadRef}
      onClose={props.onClose}
    />
  );
}

export function ThreadDetailsArtifacts(props: {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot?: string | undefined;
  readonly availableEditors: ReadonlyArray<EditorId>;
  readonly onOpenAll: () => void;
}) {
  const gt = useGT();
  const router = useRouter({ warn: false });
  const turnItems = useTimelineVisibleTurnItems(props.threadRef);
  const checkpoints = useThreadCheckpointSummaries(props.threadRef);
  const threadShell = useQuietThreadShell(props.threadRef);
  const serverConfig = useServerConfigs().get(props.threadRef.environmentId);
  const canOperateShell = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthOrchestrationOperateScope,
  );
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const openInPreferredEditor = useOpenInPreferredEditor(
    props.threadRef.environmentId,
    props.availableEditors,
    props.workspaceRoot,
  );
  const [activeHtmlRender, setActiveHtmlRender] = useState<HtmlRenderReference | null>(null);

  const canRevealInFolder =
    isElectron &&
    canOperateShell &&
    serverConfig?.shellRevealInFileManager === true &&
    serverConfig.availableEditors.includes("file-manager");

  const rawItems = turnItems.map((entry) => entry.item);

  const artifacts = extractThreadArtifacts({
    turnItems: rawItems,
    checkpoints,
    workspaceRoot: props.workspaceRoot ?? null,
  });

  const htmlRendersByAttachment = new Map<string, InlineHtmlRenderArtifact>();
  for (const item of rawItems) {
    if (item.type !== "dynamic_tool" || item.status !== "completed") continue;
    const htmlRender = htmlRenderFromToolItem(item);
    if (!htmlRender) continue;
    htmlRendersByAttachment.delete(htmlRender.attachmentId);
    htmlRendersByAttachment.set(htmlRender.attachmentId, {
      id: `html-render:${htmlRender.attachmentId}`,
      htmlRender,
      runId: item.runId ?? null,
    });
  }
  const htmlRenders = [...htmlRendersByAttachment.values()].reverse();

  const threadKey = scopedThreadKey(props.threadRef);

  const handleRevealFile = (fullPath: string) => {
    if (
      !canRevealInFolder ||
      !readEnvironmentScope(props.threadRef.environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    void openInEditor({
      environmentId: props.threadRef.environmentId,
      input: { cwd: fullPath, editor: "file-manager", reveal: true },
    }).then((result) => {
      if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Unable to reveal file"),
          description: error instanceof Error ? error.message : gt("An error occurred."),
        }),
      );
    });
  };

  const handleOpenFile = (request: ArtifactOpenFileRequest) => {
    if (request.kind === "package") {
      if (canRevealInFolder) {
        handleRevealFile(request.fullPath);
        return;
      }
      void openInPreferredEditor(request.fullPath);
      return;
    }

    if (request.relativePath !== null) {
      useRightPanelStore.getState().openFile(props.threadRef, request.relativePath, request.line);
      return;
    }

    if (!props.workspaceRoot) {
      void openInPreferredEditor(request.fullPath);
      return;
    }

    useRightPanelStore.getState().openFile(props.threadRef, request.fullPath, request.line);
  };

  const handlePreviewImage = (src: string | null, entry: InlineImageEntry) => {
    if (!src) {
      handleOpenFile({
        fullPath: entry.fullPath,
        relativePath: entry.relativePath,
        kind: entry.kind,
        line: entry.line,
      });
      return;
    }
    openExpandedImagePreview(threadKey, {
      images: [
        {
          name: entry.title,
          src,
        },
      ],
      index: 0,
    });
  };

  const handleAttachImage = (src: string | null, entry: InlineImageEntry) => {
    const fallbackMention = serializeComposerFileLink(entry.relativePath ?? entry.fullPath);
    if (!src) {
      insertTextIntoThreadComposer(threadKey, fallbackMention);
      return;
    }
    void fetchImageUrlAsFile(src, entry.title).then((file) => {
      if (file) {
        void attachFilesToThreadComposer(threadKey, [file]);
        return;
      }
      insertTextIntoThreadComposer(threadKey, fallbackMention);
    });
  };

  const handleCopyText = (value: string) => {
    if (typeof window === "undefined" || !navigator.clipboard?.writeText) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to copy"),
          description: gt("Clipboard API unavailable."),
        }),
      );
      return;
    }
    void navigator.clipboard.writeText(value).catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to copy"),
          description: error instanceof Error ? error.message : gt("An error occurred."),
        }),
      );
    });
  };

  const handleOpenExternalUrl = (url: string) => {
    const api = readLocalApi();
    if (api) {
      void api.shell.openExternal(url).catch(() => {
        window.open(url, "_blank", "noopener,noreferrer");
      });
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const handleJumpToMessage = (messageId: string, quote: string) => {
    const sourceEl = document.querySelector<HTMLElement>(
      `[data-assistant-citation-source="${CSS.escape(messageId)}"]`,
    );
    if (sourceEl) {
      sourceEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    if (!router) return;
    void router.navigate(
      assistantCitationNavigation(
        {
          version: 1,
          environmentId: props.threadRef.environmentId,
          threadId: props.threadRef.threadId,
          messageId: MessageId.make(messageId),
          text: quote,
          start: 0,
          end: quote.length,
          prefix: "",
          suffix: "",
        },
        threadShell,
      ),
    );
  };

  return (
    <>
      <ThreadDetailsArtifactsView
        artifacts={artifacts}
        htmlRenders={htmlRenders}
        latestRunId={threadShell?.latestRun?.runId ?? null}
        threadRef={props.threadRef}
        environmentId={props.threadRef.environmentId}
        workspaceRoot={props.workspaceRoot}
        canRevealInFolder={canRevealInFolder}
        onOpenAll={props.onOpenAll}
        onOpenFile={handleOpenFile}
        onOpenHtmlRender={setActiveHtmlRender}
        onPreviewImage={handlePreviewImage}
        onAttachImage={handleAttachImage}
        onRevealFile={handleRevealFile}
        onCopyText={handleCopyText}
        onOpenExternalUrl={handleOpenExternalUrl}
        onJumpToMessage={handleJumpToMessage}
      />
      {activeHtmlRender ? (
        <ArtifactHtmlRenderModal
          environmentId={props.threadRef.environmentId}
          threadRef={props.threadRef}
          htmlRender={activeHtmlRender}
          onClose={() => setActiveHtmlRender(null)}
        />
      ) : null}
    </>
  );
}
