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
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileCodeIcon,
  FileDiffIcon,
  FileIcon,
  FileTextIcon,
  FolderOpenIcon,
  GlobeIcon,
  ImageIcon,
  LayersIcon,
  Link2Icon,
  MessageSquareIcon,
  PackageIcon,
} from "lucide-react";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";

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
  useThreadVisibleTurnItems,
} from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  extractThreadArtifacts,
  type ArtifactFileKind,
  type ChangedFileArtifact,
  type ExternalLinkArtifact,
  type GeneratedFileArtifact,
  type ThreadArtifactsResult,
  type TurnSummaryArtifact,
} from "./extractThreadArtifacts";

export type ArtifactFileExistence = "exists" | "missing" | "loading";

export interface ArtifactOpenFileRequest {
  readonly fullPath: string;
  readonly relativePath: string | null;
  readonly kind: ArtifactFileKind;
  readonly line?: number | undefined;
}

type ArtifactFilterCategory = "all" | "generated" | "changed" | "links" | "summaries";

interface ArtifactWallPanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot?: string | undefined;
  readonly availableEditors: ReadonlyArray<EditorId>;
  readonly onOpenFile: (relativePath: string) => void;
}

interface ArtifactWallPanelViewProps {
  readonly artifacts: ThreadArtifactsResult;
  readonly environmentId: EnvironmentId | null;
  readonly workspaceRoot?: string | undefined;
  readonly canRevealInFolder: boolean;
  readonly resolveFileExistence?: ((fullPath: string) => ArtifactFileExistence) | undefined;
  readonly onOpenFile: (request: ArtifactOpenFileRequest) => void;
  readonly onRevealFile: (fullPath: string) => void;
  readonly onCopyText: (value: string) => void;
  readonly onOpenExternalUrl: (url: string) => void;
  readonly onJumpToMessage: (messageId: string, quote: string) => void;
}

function useArtifactFileExistence(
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

function GeneratedKindIcon({ kind }: { readonly kind: ArtifactFileKind }) {
  switch (kind) {
    case "image":
      return <ImageIcon className="size-3.5 shrink-0 text-info" aria-hidden />;
    case "web":
      return <GlobeIcon className="size-3.5 shrink-0 text-success" aria-hidden />;
    case "document":
      return <FileTextIcon className="size-3.5 shrink-0 text-warning" aria-hidden />;
    case "package":
      return <PackageIcon className="size-3.5 shrink-0 text-primary" aria-hidden />;
    case "file":
      return <FileIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
  }
}

function ArtifactSection(props: {
  readonly title: string;
  readonly count: number;
  readonly truncated: boolean;
  readonly icon: ReactNode;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="rounded-lg border border-border/70 bg-card/40">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent/40"
      >
        {open ? (
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        )}
        {props.icon}
        <span className="min-w-0 flex-1 truncate">{props.title}</span>
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-2xs tabular-nums text-muted-foreground">
          {props.count}
          {props.truncated ? "+" : ""}
        </span>
      </button>
      {open ? (
        <ul className="divide-y divide-border/50 border-t border-border/50">{props.children}</ul>
      ) : null}
    </section>
  );
}

function ArtifactFileRow(props: {
  readonly fileName: string;
  readonly directory: string;
  readonly fullPath: string;
  readonly relativePath: string | null;
  readonly kind: ArtifactFileKind;
  readonly line?: number | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly icon: ReactNode;
  readonly environmentId: EnvironmentId | null;
  readonly workspaceRoot?: string | undefined;
  readonly canRevealInFolder: boolean;
  readonly copiedKey: string | null;
  readonly rowKey: string;
  readonly resolveFileExistence?: ((fullPath: string) => ArtifactFileExistence) | undefined;
  readonly onOpenFile: (request: ArtifactOpenFileRequest) => void;
  readonly onRevealFile: (fullPath: string) => void;
  readonly onCopy: (key: string, value: string) => void;
}) {
  const gt = useGT();
  const existence = useArtifactFileExistence(
    props.environmentId,
    props.fullPath,
    props.workspaceRoot,
    props.resolveFileExistence,
  );
  const missing = existence === "missing";
  const copied = props.copiedKey === props.rowKey;

  return (
    <li className="group flex items-center gap-2 px-3 py-2 text-xs hover:bg-accent/35">
      {props.icon}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <SharedTooltipTrigger
            label={props.fullPath}
            variant="code"
            render={
              <span
                className={cn(
                  "[overflow-wrap:anywhere] font-medium",
                  missing ? "text-muted-foreground line-through" : "text-foreground",
                )}
              />
            }
          >
            {props.fileName}
          </SharedTooltipTrigger>
          {props.line !== undefined ? (
            <span className="shrink-0 rounded bg-muted/80 px-1 py-0.5 font-mono text-3xs text-muted-foreground">
              L{props.line}
            </span>
          ) : null}
          {missing ? (
            <span className="shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-3xs font-medium text-destructive">
              <T>File removed</T>
            </span>
          ) : null}
          {!missing &&
          props.additions !== undefined &&
          props.deletions !== undefined &&
          (props.additions > 0 || props.deletions > 0) ? (
            <span className="ml-auto flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums">
              {props.additions > 0 ? (
                <span className="text-diff-addition">+{props.additions}</span>
              ) : null}
              {props.deletions > 0 ? (
                <span className="text-diff-deletion">-{props.deletions}</span>
              ) : null}
            </span>
          ) : null}
        </div>
        {props.directory ? (
          <p className="truncate text-2xs text-muted-foreground">{props.directory}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <SharedTooltipTrigger
          label={missing ? gt("File removed") : gt("Open file")}
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Open file")}
              disabled={missing}
              onClick={() =>
                props.onOpenFile({
                  fullPath: props.fullPath,
                  relativePath: props.relativePath,
                  kind: props.kind,
                  line: props.line,
                })
              }
            />
          }
        >
          <ExternalLinkIcon className="size-3.5" aria-hidden />
        </SharedTooltipTrigger>
        {props.canRevealInFolder ? (
          <SharedTooltipTrigger
            label={missing ? gt("File removed") : gt("Reveal in folder")}
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Reveal in folder")}
                disabled={missing}
                onClick={() => props.onRevealFile(props.fullPath)}
              />
            }
          >
            <FolderOpenIcon className="size-3.5" aria-hidden />
          </SharedTooltipTrigger>
        ) : null}
        <SharedTooltipTrigger
          label={copied ? gt("Copied") : gt("Copy path")}
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Copy path")}
              onClick={() => props.onCopy(props.rowKey, props.fullPath)}
            />
          }
        >
          {copied ? (
            <CheckIcon className="size-3.5 text-success" aria-hidden />
          ) : (
            <CopyIcon className="size-3.5" aria-hidden />
          )}
        </SharedTooltipTrigger>
      </div>
    </li>
  );
}

export function ArtifactWallPanelView(props: ArtifactWallPanelViewProps) {
  const gt = useGT();
  const [filter, setFilter] = useState<ArtifactFilterCategory>("all");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const { artifacts } = props;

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

  const filterTabs: ReadonlyArray<{
    readonly id: ArtifactFilterCategory;
    readonly label: string;
    readonly count: number;
  }> = [
    { id: "all", label: gt("All"), count: artifacts.totalCount },
    { id: "generated", label: gt("Generated"), count: artifacts.generatedFiles.length },
    { id: "changed", label: gt("Changed files"), count: artifacts.changedFiles.length },
    { id: "links", label: gt("Links"), count: artifacts.externalLinks.length },
    { id: "summaries", label: gt("Summaries"), count: artifacts.turnSummaries.length },
  ];

  const showGenerated =
    (filter === "all" || filter === "generated") && artifacts.generatedFiles.length > 0;
  const showChanged =
    (filter === "all" || filter === "changed") && artifacts.changedFiles.length > 0;
  const showLinks = (filter === "all" || filter === "links") && artifacts.externalLinks.length > 0;
  const showSummaries =
    (filter === "all" || filter === "summaries") && artifacts.turnSummaries.length > 0;
  const hasVisibleContent = showGenerated || showChanged || showLinks || showSummaries;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background text-foreground">
      <div className="flex shrink-0 flex-col gap-2 border-b border-border/70 px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <LayersIcon className="size-3.5 text-muted-foreground" aria-hidden />
            <span>
              <T>Artifacts</T>
            </span>
          </div>
          {artifacts.totalCount > 0 ? (
            <span className="text-2xs tabular-nums text-muted-foreground">
              {artifacts.totalCount}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label={gt("Filter artifacts")}>
          {filterTabs.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(tab.id)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium transition-colors",
                  active
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                <span>{tab.label}</span>
                {tab.count > 0 ? (
                  <span className="tabular-nums opacity-75">{tab.count}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-3 p-3">
          {!hasVisibleContent ? (
            <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border/70 px-4 py-10 text-center">
              <LayersIcon className="size-6 text-muted-foreground/70" aria-hidden />
              <p className="text-xs font-medium text-foreground">
                {artifacts.totalCount === 0 ? (
                  <T>No artifacts in this conversation yet</T>
                ) : (
                  <T>No artifacts in this category</T>
                )}
              </p>
              <p className="max-w-xs text-2xs text-muted-foreground">
                <T>
                  Modified files, generated images, documents, external links, and turn summaries
                  will appear here automatically.
                </T>
              </p>
            </div>
          ) : (
            <>
              {showGenerated ? (
                <ArtifactSection
                  title={gt("Generated files")}
                  count={artifacts.generatedFiles.length}
                  truncated={artifacts.truncated.generatedFiles}
                  icon={<PackageIcon className="size-3.5 shrink-0 text-info" aria-hidden />}
                >
                  {artifacts.generatedFiles.map((file: GeneratedFileArtifact) => (
                    <ArtifactFileRow
                      key={file.id}
                      rowKey={file.id}
                      fileName={file.fileName}
                      directory={file.directory}
                      fullPath={file.fullPath}
                      relativePath={file.relativePath}
                      kind={file.kind}
                      {...(file.line !== undefined ? { line: file.line } : {})}
                      icon={<GeneratedKindIcon kind={file.kind} />}
                      environmentId={props.environmentId}
                      workspaceRoot={props.workspaceRoot}
                      canRevealInFolder={props.canRevealInFolder}
                      copiedKey={copiedKey}
                      resolveFileExistence={props.resolveFileExistence}
                      onOpenFile={props.onOpenFile}
                      onRevealFile={props.onRevealFile}
                      onCopy={handleCopy}
                    />
                  ))}
                </ArtifactSection>
              ) : null}

              {showChanged ? (
                <ArtifactSection
                  title={gt("Changed files")}
                  count={artifacts.changedFiles.length}
                  truncated={artifacts.truncated.changedFiles}
                  icon={<FileDiffIcon className="size-3.5 shrink-0 text-success" aria-hidden />}
                >
                  {artifacts.changedFiles.map((file: ChangedFileArtifact) => (
                    <ArtifactFileRow
                      key={file.id}
                      rowKey={file.id}
                      fileName={file.fileName}
                      directory={file.directory}
                      fullPath={file.fullPath}
                      relativePath={file.relativePath}
                      kind="file"
                      additions={file.additions}
                      deletions={file.deletions}
                      icon={
                        <FileCodeIcon
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                      }
                      environmentId={props.environmentId}
                      workspaceRoot={props.workspaceRoot}
                      canRevealInFolder={props.canRevealInFolder}
                      copiedKey={copiedKey}
                      resolveFileExistence={props.resolveFileExistence}
                      onOpenFile={props.onOpenFile}
                      onRevealFile={props.onRevealFile}
                      onCopy={handleCopy}
                    />
                  ))}
                </ArtifactSection>
              ) : null}

              {showLinks ? (
                <ArtifactSection
                  title={gt("External links")}
                  count={artifacts.externalLinks.length}
                  truncated={artifacts.truncated.externalLinks}
                  icon={<Link2Icon className="size-3.5 shrink-0 text-info" aria-hidden />}
                >
                  {artifacts.externalLinks.map((link: ExternalLinkArtifact) => {
                    const copied = copiedKey === link.id;
                    return (
                      <li
                        key={link.id}
                        className="group flex items-center gap-2 px-3 py-2 text-xs hover:bg-accent/35"
                      >
                        <GlobeIcon
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                        <div className="min-w-0 flex-1">
                          <SharedTooltipTrigger
                            label={link.url}
                            variant="code"
                            render={
                              <p className="[overflow-wrap:anywhere] font-medium text-foreground" />
                            }
                          >
                            {link.label ?? link.url}
                          </SharedTooltipTrigger>
                          <p className="truncate text-2xs text-muted-foreground">{link.host}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <SharedTooltipTrigger
                            label={gt("Open link")}
                            render={
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost-muted"
                                aria-label={gt("Open link")}
                                onClick={() => props.onOpenExternalUrl(link.url)}
                              />
                            }
                          >
                            <ExternalLinkIcon className="size-3.5" aria-hidden />
                          </SharedTooltipTrigger>
                          <SharedTooltipTrigger
                            label={copied ? gt("Copied") : gt("Copy link")}
                            render={
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost-muted"
                                aria-label={gt("Copy link")}
                                onClick={() => handleCopy(link.id, link.url)}
                              />
                            }
                          >
                            {copied ? (
                              <CheckIcon className="size-3.5 text-success" aria-hidden />
                            ) : (
                              <CopyIcon className="size-3.5" aria-hidden />
                            )}
                          </SharedTooltipTrigger>
                        </div>
                      </li>
                    );
                  })}
                </ArtifactSection>
              ) : null}

              {showSummaries ? (
                <ArtifactSection
                  title={gt("Turn summaries")}
                  count={artifacts.turnSummaries.length}
                  truncated={artifacts.truncated.turnSummaries}
                  icon={
                    <MessageSquareIcon className="size-3.5 shrink-0 text-warning" aria-hidden />
                  }
                >
                  {artifacts.turnSummaries.map((item: TurnSummaryArtifact) => {
                    const copied = copiedKey === item.id;
                    return (
                      <li
                        key={item.id}
                        className="group flex items-start gap-2 px-3 py-2 text-xs hover:bg-accent/35"
                      >
                        <span className="mt-0.5 shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-3xs tabular-nums text-muted-foreground">
                          #{item.turnNumber}
                        </span>
                        <p className="min-w-0 flex-1 break-words leading-relaxed text-foreground">
                          {item.summary}
                        </p>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <SharedTooltipTrigger
                            label={gt("Jump to message")}
                            render={
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost-muted"
                                aria-label={gt("Jump to message")}
                                onClick={() => props.onJumpToMessage(item.messageId, item.quote)}
                              />
                            }
                          >
                            <MessageSquareIcon className="size-3.5" aria-hidden />
                          </SharedTooltipTrigger>
                          <SharedTooltipTrigger
                            label={copied ? gt("Copied") : gt("Copy summary")}
                            render={
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost-muted"
                                aria-label={gt("Copy summary")}
                                onClick={() => handleCopy(item.id, item.summary)}
                              />
                            }
                          >
                            {copied ? (
                              <CheckIcon className="size-3.5 text-success" aria-hidden />
                            ) : (
                              <CopyIcon className="size-3.5" aria-hidden />
                            )}
                          </SharedTooltipTrigger>
                        </div>
                      </li>
                    );
                  })}
                </ArtifactSection>
              ) : null}
            </>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

export default function ArtifactWallPanel(props: ArtifactWallPanelProps) {
  const gt = useGT();
  const router = useRouter({ warn: false });
  const turnItems = useThreadVisibleTurnItems(props.threadRef);
  const checkpoints = useThreadCheckpointSummaries(props.threadRef);
  const threadShell = useQuietThreadShell(props.threadRef);
  const serverConfig = useServerConfigs().get(props.environmentId);
  const canOperateShell = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const openInPreferredEditor = useOpenInPreferredEditor(
    props.environmentId,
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
      !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    void openInEditor({
      environmentId: props.environmentId,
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
    // Packages (.exe, .apk, .zip, etc.) cannot render in a text preview; reveal or hand off to host.
    if (request.kind === "package") {
      if (canRevealInFolder) {
        handleRevealFile(request.fullPath);
        return;
      }
      void openInPreferredEditor(request.fullPath);
      return;
    }

    if (request.relativePath !== null) {
      if (request.line === undefined) {
        props.onOpenFile(request.relativePath);
      } else {
        useRightPanelStore.getState().openFile(props.threadRef, request.relativePath, request.line);
      }
      return;
    }

    if (!props.workspaceRoot) {
      void openInPreferredEditor(request.fullPath);
      return;
    }

    // Outside workspace root: open directly in the built-in file preview panel (supports images/docs/code).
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
    <ArtifactWallPanelView
      artifacts={artifacts}
      environmentId={props.environmentId}
      workspaceRoot={props.workspaceRoot}
      canRevealInFolder={canRevealInFolder}
      onOpenFile={handleOpenFile}
      onRevealFile={handleRevealFile}
      onCopyText={handleCopyText}
      onOpenExternalUrl={handleOpenExternalUrl}
      onJumpToMessage={handleJumpToMessage}
    />
  );
}
