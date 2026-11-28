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
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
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
  ImageIcon,
  LayersIcon,
  MessageSquareIcon,
  PackageIcon,
} from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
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

import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "../chat/threadDetailsPanelStyles";
import { workspaceAssetResource } from "../files/filePreviewMode";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { type ArtifactFileExistence, type ArtifactOpenFileRequest } from "./ArtifactWallPanel";
import {
  extractThreadArtifacts,
  type ArtifactFileKind,
  type ThreadArtifactsResult,
} from "./extractThreadArtifacts";

const INLINE_LIST_LIMIT = 4;
const INLINE_IMAGE_LIMIT_ALL = 2;
const INLINE_IMAGE_LIMIT_ONLY = 4;

type InlineArtifactFilter = "all" | "images" | "files" | "links";
type InlineArtifactScope = "latest" | "all";

function resolveArtifactRuns(
  artifacts: ThreadArtifactsResult,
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

function collectInlineArtifacts(artifacts: ThreadArtifactsResult) {
  const images: InlineImageEntry[] = [];
  const files: Array<Extract<InlineArtifactEntry, { category: "generated" | "changed" }>> = [];
  const links: Array<Extract<InlineArtifactEntry, { category: "link" }>> = [];
  const summaries: Array<Extract<InlineArtifactEntry, { category: "summary" }>> = [];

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

  return { images, files, links, summaries };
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

function InlineFileIconBadge(props: {
  readonly category: "generated" | "changed" | "link" | "summary";
  readonly kind?: ArtifactFileKind | undefined;
}) {
  if (props.category === "link") {
    return (
      <span className="inline-flex size-5.5 shrink-0 items-center justify-center rounded-md bg-info/15 text-info">
        <GlobeIcon aria-hidden className="size-3.5" />
      </span>
    );
  }
  if (props.category === "summary") {
    return (
      <span className="inline-flex size-5.5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <MessageSquareIcon aria-hidden className="size-3.5" />
      </span>
    );
  }
  if (props.category === "changed") {
    return (
      <span className="inline-flex size-5.5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <FileCodeIcon aria-hidden className="size-3.5" />
      </span>
    );
  }
  switch (props.kind) {
    case "image":
      return (
        <span className="inline-flex size-5.5 shrink-0 items-center justify-center rounded-md bg-info/15 text-info">
          <ImageIcon aria-hidden className="size-3.5" />
        </span>
      );
    case "web":
      return (
        <span className="inline-flex size-5.5 shrink-0 items-center justify-center rounded-md bg-success/15 text-success">
          <GlobeIcon aria-hidden className="size-3.5" />
        </span>
      );
    case "document":
      return (
        <span className="inline-flex size-5.5 shrink-0 items-center justify-center rounded-md bg-warning/15 text-warning">
          <FileTextIcon aria-hidden className="size-3.5" />
        </span>
      );
    case "package":
      return (
        <span className="inline-flex size-5.5 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
          <PackageIcon aria-hidden className="size-3.5" />
        </span>
      );
    default:
      return (
        <span className="inline-flex size-5.5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <FileIcon aria-hidden className="size-3.5" />
        </span>
      );
  }
}

function InlineArtifactImageCard(props: {
  readonly entry: InlineImageEntry;
  readonly threadRef?: ScopedThreadRef | null | undefined;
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
  const [imageError, setImageError] = useState(false);
  const existence = useInlineFileExistence(
    props.environmentId,
    entry.fullPath,
    props.workspaceRoot,
    props.resolveFileExistence,
  );
  const missing = existence === "missing";

  const resource: AssetResource | null =
    !missing && props.threadRef && props.environmentId !== null
      ? props.workspaceRoot
        ? workspaceAssetResource({
            kind: "media-file",
            threadRef: props.threadRef,
            draft: false,
            workspaceRoot: props.workspaceRoot,
            absolutePath: entry.fullPath,
          })
        : {
            _tag: "media-file",
            threadId: props.threadRef.threadId,
            path: entry.fullPath,
          }
      : null;

  const assetUrl = useAssetUrlState(props.environmentId, resource);
  const thumbnailSrc = !missing && !imageError && assetUrl._tag === "Success" ? assetUrl.url : null;

  return (
    <li className="group relative overflow-hidden rounded-lg border border-border/80 bg-muted/35">
      <SharedTooltipTrigger
        label={missing ? gt("File removed") : entry.fullPath}
        variant={missing ? "default" : "code"}
        side="left"
        render={
          <button
            type="button"
            disabled={missing}
            className={cn(
              "relative flex h-16 w-full cursor-pointer flex-col justify-end overflow-hidden text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              missing && "cursor-not-allowed opacity-65",
            )}
            onClick={() =>
              props.onOpenFile({
                fullPath: entry.fullPath,
                relativePath: entry.relativePath,
                kind: entry.kind,
                line: entry.line,
              })
            }
          />
        }
      >
        {thumbnailSrc ? (
          <img
            src={thumbnailSrc}
            alt={entry.title}
            loading="lazy"
            className="absolute inset-0 size-full object-cover transition-transform duration-200 group-hover:scale-105"
            onError={() => setImageError(true)}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-info/15 via-muted/40 to-card">
            <ImageIcon aria-hidden className="size-5 text-info/70" />
          </div>
        )}
        <div className="relative z-10 flex items-center gap-1 bg-background/80 px-1.5 py-0.5 backdrop-blur-xs">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-2xs font-medium leading-4",
              missing ? "text-muted-foreground line-through" : "text-foreground",
            )}
          >
            {entry.title}
          </span>
          {missing ? (
            <span className="shrink-0 rounded bg-destructive/15 px-1 text-3xs font-medium text-destructive">
              <T>File removed</T>
            </span>
          ) : null}
        </div>
      </SharedTooltipTrigger>

      <div className="pointer-events-none absolute right-1 top-1 z-20 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
        {props.canRevealInFolder && !missing ? (
          <SharedTooltipTrigger
            label={gt("Reveal in folder")}
            side="left"
            render={
              <button
                type="button"
                aria-label={gt("Reveal in folder")}
                className="inline-flex size-5 items-center justify-center rounded bg-background/85 text-foreground shadow-xs backdrop-blur-xs hover:bg-background"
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
              className="inline-flex size-5 items-center justify-center rounded bg-background/85 text-foreground shadow-xs backdrop-blur-xs hover:bg-background"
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
  const actionCount = Number(props.canRevealInFolder && !missing) + 1;

  return (
    <li className="group relative flex items-center rounded-lg">
      <SharedTooltipTrigger
        label={missing ? gt("File removed") : entry.fullPath}
        variant={missing ? "default" : "code"}
        side="left"
        render={
          <ThreadDetailsControl
            size="sm"
            variant="ghost"
            part="row"
            multiline
            disabled={missing}
            onClick={() =>
              props.onOpenFile({
                fullPath: entry.fullPath,
                relativePath: entry.relativePath,
                kind: entry.kind,
                line: entry.line,
              })
            }
          />
        }
      >
        <InlineFileIconBadge category={entry.category} kind={entry.kind} />
        <span
          className={cn(
            "flex min-w-0 flex-1 flex-col gap-0.5",
            actionCount === 1 && "pe-6",
            actionCount === 2 && "pe-12",
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                "truncate text-sm font-medium leading-4",
                missing ? "text-muted-foreground line-through" : "text-foreground/85",
              )}
            >
              {entry.title}
            </span>
            {missing ? (
              <span className="shrink-0 rounded bg-destructive/15 px-1 py-0.5 text-3xs font-medium leading-none text-destructive">
                <T>File removed</T>
              </span>
            ) : null}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-2xs font-normal leading-4 text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">{entry.subtitle}</span>
            {!missing &&
            entry.additions !== undefined &&
            entry.deletions !== undefined &&
            (entry.additions > 0 || entry.deletions > 0) ? (
              <span className="flex shrink-0 items-center gap-1 font-mono tabular-nums">
                {entry.additions > 0 ? (
                  <span className="text-diff-addition-foreground">+{entry.additions}</span>
                ) : null}
                {entry.deletions > 0 ? (
                  <span className="text-diff-deletion-foreground">-{entry.deletions}</span>
                ) : null}
              </span>
            ) : null}
          </span>
        </span>
      </SharedTooltipTrigger>

      <div className="pointer-events-none absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
        {props.canRevealInFolder && !missing ? (
          <SharedTooltipTrigger
            label={gt("Reveal in folder")}
            side="left"
            render={
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                aria-label={gt("Reveal in folder")}
                onClick={() => props.onRevealFile(entry.fullPath)}
              />
            }
          >
            <FolderOpenIcon aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null}
        <SharedTooltipTrigger
          label={props.copied ? gt("Copied") : gt("Copy path")}
          side="left"
          render={
            <ThreadDetailsControl
              size="icon-xs"
              variant="ghost"
              part="icon"
              aria-label={gt("Copy path")}
              onClick={() => props.onCopy(entry.key, entry.fullPath)}
            />
          }
        >
          {props.copied ? (
            <CheckIcon aria-hidden className="size-3.5 text-success" />
          ) : (
            <CopyIcon aria-hidden className="size-3.5" />
          )}
        </SharedTooltipTrigger>
      </div>
    </li>
  );
}

interface ThreadDetailsArtifactsViewProps {
  readonly artifacts: ThreadArtifactsResult;
  readonly latestRunId?: string | null | undefined;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly workspaceRoot?: string | undefined;
  readonly canRevealInFolder: boolean;
  readonly resolveFileExistence?: ((fullPath: string) => ArtifactFileExistence) | undefined;
  readonly onOpenAll: () => void;
  readonly onOpenFile: (request: ArtifactOpenFileRequest) => void;
  readonly onRevealFile: (fullPath: string) => void;
  readonly onCopyText: (value: string) => void;
  readonly onOpenExternalUrl: (url: string) => void;
  readonly onJumpToMessage: (messageId: string, quote: string) => void;
}

export function ThreadDetailsArtifactsView(props: ThreadDetailsArtifactsViewProps) {
  const gt = useGT();
  const [scope, setScope] = useState<InlineArtifactScope>("latest");
  const [filter, setFilter] = useState<InlineArtifactFilter>("all");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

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

  const totalCount = props.artifacts.totalCount;
  const { latestRunId, hasMultipleTurns } = resolveArtifactRuns(props.artifacts, props.latestRunId);
  const latestTurnArtifacts =
    hasMultipleTurns && latestRunId !== null
      ? filterArtifactsByRun(props.artifacts, latestRunId)
      : props.artifacts;
  const activeScope: InlineArtifactScope =
    hasMultipleTurns && latestTurnArtifacts.totalCount > 0 ? scope : "all";
  const scopedArtifacts = activeScope === "latest" ? latestTurnArtifacts : props.artifacts;

  const { images, files, links, summaries } = collectInlineArtifacts(scopedArtifacts);
  const scopedCount = scopedArtifacts.totalCount;

  if (totalCount === 0) {
    return (
      <ThreadDetailsSection
        headingId="thread-details-artifacts"
        title={gt("Artifacts")}
        showHeading={false}
      >
        <ThreadDetailsControl size="xs" variant="ghost" part="row" panel onClick={props.onOpenAll}>
          <LayersIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
          <span className={cn("ml-0.5 flex-1", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
            <T>Artifacts</T>
          </span>
          <span className="text-2xs font-normal text-muted-foreground">
            <T>None</T>
          </span>
        </ThreadDetailsControl>
      </ThreadDetailsSection>
    );
  }

  const filterPills: Array<{ id: InlineArtifactFilter; label: string; count: number }> = [
    { id: "all", label: gt("All"), count: scopedCount },
    ...(images.length > 0
      ? [{ id: "images" as const, label: gt("Images"), count: images.length }]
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

  const visibleImages =
    activeFilter === "images"
      ? images.slice(0, INLINE_IMAGE_LIMIT_ONLY)
      : activeFilter === "all"
        ? images.slice(0, INLINE_IMAGE_LIMIT_ALL)
        : [];

  let listEntries: InlineArtifactEntry[] = [];
  if (activeFilter === "files") {
    listEntries = files.slice(0, INLINE_LIST_LIMIT);
  } else if (activeFilter === "links") {
    listEntries = links.slice(0, INLINE_LIST_LIMIT);
  } else if (activeFilter === "all") {
    const remainingSlots = Math.max(2, INLINE_LIST_LIMIT - (visibleImages.length > 0 ? 1 : 0));
    const combined: InlineArtifactEntry[] = [...files, ...links];
    if (combined.length === 0 && visibleImages.length === 0) {
      combined.push(...summaries);
    }
    listEntries = combined.slice(0, remainingSlots);
  }

  const visibleCount = visibleImages.length + listEntries.length;

  return (
    <ThreadDetailsSection
      headingId="thread-details-artifacts"
      title={gt("Artifacts")}
      icon={<LayersIcon className="size-3" />}
      actions={
        <div className="flex items-center gap-1">
          {hasMultipleTurns && latestTurnArtifacts.totalCount > 0 ? (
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
                  This turn <Var>{latestTurnArtifacts.totalCount}</Var>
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
              <T>
                View all (<Var>{totalCount}</Var>)
              </T>
            </span>
            <ChevronRightIcon aria-hidden className="size-3.5" />
          </ThreadDetailsControl>
        </div>
      }
    >
      {filterPills.length > 2 ? (
        <div
          role="group"
          aria-label={gt("Filter artifacts")}
          className="mb-1.5 flex flex-wrap gap-1 px-1.5"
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
                <span className="font-mono text-3xs tabular-nums opacity-80">{pill.count}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {visibleImages.length > 0 ? (
        <ul className="m-0 mb-1.5 grid list-none grid-cols-2 gap-1.5 px-1.5 p-0">
          {visibleImages.map((entry) => (
            <InlineArtifactImageCard
              key={entry.key}
              entry={entry}
              threadRef={props.threadRef}
              environmentId={props.environmentId}
              workspaceRoot={props.workspaceRoot}
              canRevealInFolder={props.canRevealInFolder}
              copied={copiedKey === entry.key}
              resolveFileExistence={props.resolveFileExistence}
              onOpenFile={props.onOpenFile}
              onRevealFile={props.onRevealFile}
              onCopy={handleCopy}
            />
          ))}
        </ul>
      ) : null}

      {listEntries.length > 0 ? (
        <ul className="m-0 list-none p-0">
          {listEntries.map((entry) => {
            const copied = copiedKey === entry.key;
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
                <li key={entry.key} className="group relative flex items-center rounded-lg">
                  <SharedTooltipTrigger
                    label={entry.url}
                    variant="code"
                    side="left"
                    render={
                      <ThreadDetailsControl
                        size="sm"
                        variant="ghost"
                        part="row"
                        multiline
                        onClick={() => props.onOpenExternalUrl(entry.url)}
                      />
                    }
                  >
                    <InlineFileIconBadge category="link" />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5 pe-6">
                      <span className="truncate text-sm font-medium leading-4 text-foreground/85">
                        {entry.title}
                      </span>
                      <span className="truncate text-2xs font-normal leading-4 text-muted-foreground">
                        {entry.subtitle}
                      </span>
                    </span>
                  </SharedTooltipTrigger>
                  <div className="pointer-events-none absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
                    <SharedTooltipTrigger
                      label={copied ? gt("Copied") : gt("Copy link")}
                      side="left"
                      render={
                        <ThreadDetailsControl
                          size="icon-xs"
                          variant="ghost"
                          part="icon"
                          aria-label={gt("Copy link")}
                          onClick={() => handleCopy(entry.key, entry.url)}
                        />
                      }
                    >
                      {copied ? (
                        <CheckIcon aria-hidden className="size-3.5 text-success" />
                      ) : (
                        <CopyIcon aria-hidden className="size-3.5" />
                      )}
                    </SharedTooltipTrigger>
                  </div>
                </li>
              );
            }

            if (entry.category !== "summary") return null;

            return (
              <li key={entry.key} className="group relative flex items-center rounded-lg">
                <ThreadDetailsControl
                  size="sm"
                  variant="ghost"
                  part="row"
                  multiline
                  onClick={() => props.onJumpToMessage(entry.messageId, entry.quote)}
                >
                  <InlineFileIconBadge category="summary" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5 pe-6">
                    <span className="truncate text-sm font-medium leading-4 text-foreground/85">
                      {entry.title}
                    </span>
                    <span className="truncate text-2xs font-normal leading-4 text-muted-foreground">
                      {entry.subtitle}
                    </span>
                  </span>
                </ThreadDetailsControl>
                <div className="pointer-events-none absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
                  <SharedTooltipTrigger
                    label={copied ? gt("Copied") : gt("Copy summary")}
                    side="left"
                    render={
                      <ThreadDetailsControl
                        size="icon-xs"
                        variant="ghost"
                        part="icon"
                        aria-label={gt("Copy summary")}
                        onClick={() => handleCopy(entry.key, entry.copyText)}
                      />
                    }
                  >
                    {copied ? (
                      <CheckIcon aria-hidden className="size-3.5 text-success" />
                    ) : (
                      <CopyIcon aria-hidden className="size-3.5" />
                    )}
                  </SharedTooltipTrigger>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      {activeFilter === "all" && totalCount > visibleCount ? (
        <ThreadDetailsControl
          variant="ghost"
          size="sm"
          part="row"
          tone="muted"
          className="w-full active:scale-100"
          onClick={props.onOpenAll}
        >
          <LayersIcon aria-hidden className="size-4 shrink-0" />
          <span>
            <T>
              Open full artifact wall (<Var>{totalCount}</Var>)
            </T>
          </span>
        </ThreadDetailsControl>
      ) : null}
    </ThreadDetailsSection>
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

  const canRevealInFolder =
    isElectron &&
    canOperateShell &&
    serverConfig?.shellRevealInFileManager === true &&
    serverConfig.availableEditors.includes("file-manager");

  const artifacts = extractThreadArtifacts({
    turnItems: turnItems.map((entry) => entry.item),
    checkpoints,
    workspaceRoot: props.workspaceRoot ?? null,
  });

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
    <ThreadDetailsArtifactsView
      artifacts={artifacts}
      latestRunId={threadShell?.latestRun?.runId ?? null}
      threadRef={props.threadRef}
      environmentId={props.threadRef.environmentId}
      workspaceRoot={props.workspaceRoot}
      canRevealInFolder={canRevealInFolder}
      onOpenAll={props.onOpenAll}
      onOpenFile={handleOpenFile}
      onRevealFile={handleRevealFile}
      onCopyText={handleCopyText}
      onOpenExternalUrl={handleOpenExternalUrl}
      onJumpToMessage={handleJumpToMessage}
    />
  );
}
