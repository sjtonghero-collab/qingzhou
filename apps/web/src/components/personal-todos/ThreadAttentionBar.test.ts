import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import { collectAttentionThreads } from "./ThreadAttentionBar";

function makeThreadShell(
  overrides: Partial<Omit<EnvironmentThreadShell, "id">> & {
    readonly id: string;
    readonly title: string;
  },
): EnvironmentThreadShell {
  const environmentId = EnvironmentId.make("local");
  const projectId = ProjectId.make("proj-1");
  return {
    environmentId,
    projectId,
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    modelSelection: { providerInstanceId: ProviderInstanceId.make("antigravity"), model: "gemini" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: null,
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: "2026-11-28T05:00:00.000Z",
    updatedAt: "2026-11-28T06:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: {} as EnvironmentThreadShell["source"],
    ...overrides,
    id: ThreadId.make(overrides.id),
  } as EnvironmentThreadShell;
}

describe("collectAttentionThreads", () => {
  it("excludes current thread and orders waiting > failed > ready", () => {
    const environmentId = EnvironmentId.make("local");
    const projectId = ProjectId.make("proj-1");
    const projectKey = scopedProjectKey(scopeProjectRef(environmentId, projectId));
    const currentKey = scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make("current")));

    const threads: EnvironmentThreadShell[] = [
      makeThreadShell({
        id: "current",
        title: "Current thread",
        hasPendingApprovals: true,
      }),
      makeThreadShell({
        id: "done-unread",
        title: "Finished build",
        latestRun: {
          runId: "r1" as never,
          status: "completed",
          requestedAt: "2026-11-28T05:00:00.000Z",
          startedAt: "2026-11-28T05:00:00.000Z",
          completedAt: "2026-11-28T06:10:00.000Z",
          assistantMessageId: null,
        },
        lastVisitedAt: "2026-11-28T05:30:00.000Z",
      }),
      makeThreadShell({
        id: "failed-run",
        title: "Broken deploy",
        latestRun: {
          runId: "r2" as never,
          status: "failed",
          requestedAt: "2026-11-28T05:00:00.000Z",
          startedAt: "2026-11-28T05:00:00.000Z",
          completedAt: "2026-11-28T06:05:00.000Z",
          assistantMessageId: null,
        },
        runtime: {
          status: "failed",
          activeRunId: null,
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          providerName: "Antigravity",
          lastError: "Deploy command exited with code 1",
          updatedAt: "2026-11-28T06:05:00.000Z",
        },
      }),
      makeThreadShell({
        id: "needs-approval",
        title: "Confirm print layout",
        hasPendingUserInput: true,
      }),
    ];

    const result = collectAttentionThreads({
      threads,
      currentThreadKey: currentKey,
      projectNameByKey: new Map([[projectKey, "Ledger"]]),
      localLastVisitedAtById: {},
    });

    expect(
      result.map((item) => ({
        id: String(item.threadId),
        kind: item.kind,
        project: item.projectName,
      })),
    ).toEqual([
      { id: "needs-approval", kind: "waiting", project: "Ledger" },
      { id: "failed-run", kind: "failed", project: "Ledger" },
      { id: "done-unread", kind: "ready", project: "Ledger" },
    ]);
  });
});
