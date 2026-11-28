import { useRouter } from "@tanstack/react-router";
import {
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
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { type ArtifactFileExistence, type ArtifactOpenFileRequest } from "./ArtifactWallPanel";
import {
  extractThreadArtifacts,
  type ArtifactFileKind,
  type ThreadArtifactsResult,
} from "./extractThreadArtifacts";

const INLINE_ARTIFACTS_LIMIT = 5;

type InlineArtifactEntry =
  | {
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

function pickInlineArtifactEntries(
  artifacts: ThreadArtifactsResult,
  limit = INLINE_ARTIFACTS_LIMIT,
): readonly InlineArtifactEntry[] {
  const entries: InlineArtifactEntry[] = [];

  for (const file of artifacts.generatedFiles) {
    entries.push({
      key: file.id,
      category: "generated",
      title: file.fileName,
      subtitle: file.directory || file.path,
      fullPath: file.fullPath,
      relativePath: file.relativePath,
      kind: file.kind,
      line: file.line,
    });
  }

  for (const file of artifacts.changedFiles) {
    entries.push({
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
    entries.push({
      key: link.id,
      category: "link",
      title: link.label ?? link.host,
      subtitle: link.host,
      url: link.url,
    });
  }

  if (entries.length === 0) {
    for (const item of artifacts.turnSummaries) {
      entries.push({
        key: item.id,
        category: "summary",
        title: item.summary,
        subtitle: `#${item.turnNumber}`,
        messageId: item.messageId,
        quote: item.quote,
        copyText: item.summary,
      });
    }
  }

  return entries.slice(0, limit);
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

function InlineFileIcon(props: {
  readonly category: "generated" | "changed";
  readonly kind: ArtifactFileKind;
}) {
  if (props.category === "changed") {
    return <FileCodeIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />;
  }
  switch (props.kind) {
    case "image":
      return <ImageIcon aria-hidden className="size-4 shrink-0 text-info" />;
    case "web":
      return <GlobeIcon aria-hidden className="size-4 shrink-0 text-success" />;
    case "document":
      return <FileTextIcon aria-hidden className="size-4 shrink-0 text-warning" />;
    case "package":
      return <PackageIcon aria-hidden className="size-4 shrink-0 text-primary" />;
    case "file":
      return <FileIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />;
  }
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
        <InlineFileIcon category={entry.category} kind={entry.kind} />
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

  const entries = pickInlineArtifactEntries(props.artifacts);
  const totalCount = props.artifacts.totalCount;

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

  return (
    <ThreadDetailsSection
      headingId="thread-details-artifacts"
      title={gt("Artifacts")}
      actions={
        <ThreadDetailsControl size="xs" variant="ghost" part="meta" onClick={props.onOpenAll}>
          <span>
            <T>
              View all (<Var>{totalCount}</Var>)
            </T>
          </span>
          <ChevronRightIcon aria-hidden className="size-3.5" />
        </ThreadDetailsControl>
      }
    >
      <ul className="m-0 list-none p-0">
        {entries.map((entry) => {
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
                  <GlobeIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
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
                <MessageSquareIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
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
      {totalCount > entries.length ? (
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
