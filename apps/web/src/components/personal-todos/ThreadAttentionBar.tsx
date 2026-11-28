import { useRouter } from "@tanstack/react-router";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useProjects, useVisibleThreadShells } from "~/state/entities";
import { useUiStateStore } from "~/uiStateStore";

import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";

export type AttentionThreadKind = "waiting" | "failed" | "ready";

export interface AttentionThreadItem {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly projectName: string | null;
  readonly kind: AttentionThreadKind;
  readonly updatedAt: string;
}

const MAX_VISIBLE_ATTENTION = 3;

const KIND_PRIORITY: Record<AttentionThreadKind, number> = {
  waiting: 0,
  failed: 1,
  ready: 2,
};

export function collectAttentionThreads(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly currentThreadKey: string | null;
  readonly projectNameByKey: ReadonlyMap<string, string>;
  readonly localLastVisitedAtById: Readonly<Record<string, string>>;
}): AttentionThreadItem[] {
  const items: AttentionThreadItem[] = [];

  for (const thread of input.threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (input.currentThreadKey !== null && key === input.currentThreadKey) continue;

    const dot = resolveSidebarFolderDot([
      {
        ...thread,
        lastVisitedAt: resolveThreadLastVisitedAt(
          thread.lastVisitedAt,
          input.localLastVisitedAtById[key],
        ),
      },
    ]);

    let kind: AttentionThreadKind | null = null;
    if (dot === "attention") kind = "waiting";
    else if (dot === "failed") kind = "failed";
    else if (dot === "unread") kind = "ready";

    if (kind === null) continue;

    const projectKey = scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId));
    items.push({
      key,
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: thread.title.trim() || String(thread.id),
      projectName: input.projectNameByKey.get(projectKey) ?? null,
      kind,
      updatedAt: thread.updatedAt,
    });
  }

  items.sort((a, b) => {
    const priorityDiff = KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];
    if (priorityDiff !== 0) return priorityDiff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return items;
}

export function ThreadAttentionBar(props: { readonly currentThreadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const router = useRouter({ warn: false });
  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const [expanded, setExpanded] = useState(false);

  const projectNameByKey = new Map<string, string>();
  for (const project of projects) {
    projectNameByKey.set(
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    );
  }

  const currentThreadKey = props.currentThreadRef ? scopedThreadKey(props.currentThreadRef) : null;

  const items = collectAttentionThreads({
    threads,
    currentThreadKey,
    projectNameByKey,
    localLastVisitedAtById,
  });

  if (items.length === 0) return null;

  const visibleItems = expanded ? items : items.slice(0, MAX_VISIBLE_ATTENTION);
  const hiddenCount = items.length - visibleItems.length;

  return (
    <div
      data-thread-attention-bar="true"
      className="mx-1 mb-2 rounded-lg border border-warning/30 bg-muted/25 p-1.5"
    >
      <div className="mb-1 flex items-center justify-between px-1 text-3xs font-medium text-muted-foreground">
        <span>
          <T>
            Needs you (<Var>{items.length}</Var>)
          </T>
        </span>
      </div>
      <ul className="m-0 list-none space-y-0.5 p-0">
        {visibleItems.map((item) => {
          const statusLabel =
            item.kind === "waiting"
              ? gt("Needs input")
              : item.kind === "failed"
                ? gt("Failed")
                : gt("Ready");
          return (
            <li key={item.key}>
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => {
                  if (!router) return;
                  void router.navigate({
                    to: "/$environmentId/$threadId",
                    params: {
                      environmentId: item.environmentId,
                      threadId: item.threadId,
                    },
                  });
                }}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    item.kind === "waiting"
                      ? "bg-warning"
                      : item.kind === "failed"
                        ? "bg-destructive"
                        : "bg-success",
                  )}
                />
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground/90">
                  {item.title}
                </span>
                {item.projectName ? (
                  <span className="max-w-16 shrink-0 truncate rounded bg-muted px-1 py-0.5 text-3xs text-muted-foreground">
                    {item.projectName}
                  </span>
                ) : null}
                <span
                  className={cn(
                    "shrink-0 rounded px-1 py-0.5 text-3xs font-medium leading-none",
                    item.kind === "waiting"
                      ? "bg-warning/15 text-warning"
                      : item.kind === "failed"
                        ? "bg-destructive/15 text-destructive"
                        : "bg-success/15 text-success",
                  )}
                >
                  {statusLabel}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {hiddenCount > 0 || (expanded && items.length > MAX_VISIBLE_ATTENTION) ? (
        <button
          type="button"
          className="mt-1 w-full cursor-pointer rounded px-1.5 py-0.5 text-left text-3xs text-muted-foreground outline-none hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? (
            <T>Show fewer</T>
          ) : (
            <T>
              Show <Var>{hiddenCount}</Var> more
            </T>
          )}
        </button>
      ) : null}
    </div>
  );
}
