import {
  EnvironmentId,
  RunAttemptId,
  RunId,
  ThreadId,
  type ScopedThreadRef,
  type TurnTokenUsage,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  aggregateChildTurnUsages,
  collectTurnSubagentChildRefs,
  resolveSubagentUsage,
} from "./RecentTurnUsage";

describe("aggregateChildTurnUsages", () => {
  it("sums input, cache read, and output across measured child turns", () => {
    const turns: TurnTokenUsage[] = [
      {
        usageScope: "main_agent",
        usageStatus: "complete",
        hasSubagents: false,
        inputTokens: 1_000,
        cachedInputTokens: 600,
        outputTokens: 150,
      },
      {
        usageScope: "main_agent",
        usageStatus: "complete",
        hasSubagents: false,
        inputTokens: 500,
        cachedInputTokens: 200,
        outputTokens: 75,
      },
      {
        usageScope: "main_agent",
        usageStatus: "unavailable",
        hasSubagents: false,
      },
    ];

    expect(aggregateChildTurnUsages(turns)).toEqual({
      inputTokens: 1_500,
      cachedInputTokens: 800,
      outputTokens: 225,
    });
  });

  it("drops cachedInputTokens when any child turn omits cache counts", () => {
    const turns: TurnTokenUsage[] = [
      {
        usageScope: "main_agent",
        usageStatus: "complete",
        hasSubagents: false,
        inputTokens: 1_000,
        cachedInputTokens: 600,
        outputTokens: 100,
      },
      {
        usageScope: "main_agent",
        usageStatus: "complete",
        hasSubagents: false,
        inputTokens: 400,
        outputTokens: 50,
      },
    ];

    expect(aggregateChildTurnUsages(turns)).toEqual({
      inputTokens: 1_400,
      outputTokens: 150,
    });
  });

  it("returns undefined for empty, unavailable, or zero-token child turns", () => {
    expect(aggregateChildTurnUsages([])).toBeUndefined();
    expect(
      aggregateChildTurnUsages([
        {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: false,
          localCommand: true,
          inputTokens: 200,
          outputTokens: 10,
        },
        {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: false,
          inputTokens: 0,
          outputTokens: 0,
        },
      ]),
    ).toBeUndefined();
  });
});

describe("resolveSubagentUsage", () => {
  it("uses native otherUsage only when hasSubagents is true and counts are positive", () => {
    expect(
      resolveSubagentUsage({
        usageScope: "main_agent",
        usageStatus: "complete",
        hasSubagents: true,
        inputTokens: 500,
        outputTokens: 100,
        otherUsage: { inputTokens: 87_409, outputTokens: 335 },
      }),
    ).toEqual({ inputTokens: 87_409, outputTokens: 335 });

    // Compaction-only otherUsage without subagents must NOT appear as subagent usage
    expect(
      resolveSubagentUsage({
        usageScope: "main_agent",
        usageStatus: "complete",
        hasSubagents: false,
        inputTokens: 500,
        outputTokens: 100,
        otherUsage: { inputTokens: 1_015, outputTokens: 12 },
      }),
    ).toBeUndefined();

    // Zero otherUsage must NOT appear as subagent usage
    expect(
      resolveSubagentUsage({
        usageScope: "main_agent",
        usageStatus: "complete",
        hasSubagents: true,
        inputTokens: 500,
        outputTokens: 100,
        otherUsage: { inputTokens: 0, outputTokens: 0 },
      }),
    ).toBeUndefined();
  });

  it("combines app-owned child usage with native otherUsage without distorting cache split", () => {
    expect(
      resolveSubagentUsage(
        {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: true,
          inputTokens: 500,
          outputTokens: 100,
          otherUsage: { inputTokens: 300, outputTokens: 50 },
        },
        { inputTokens: 1_000, cachedInputTokens: 700, outputTokens: 200 },
      ),
    ).toEqual({ inputTokens: 1_300, outputTokens: 250 });
  });
});

describe("collectTurnSubagentChildRefs", () => {
  const envId = EnvironmentId.make("env-local");
  const remoteEnvId = EnvironmentId.make("env-remote");
  const parentRef: ScopedThreadRef = { environmentId: envId, threadId: ThreadId.make("parent") };
  const attemptId = RunAttemptId.make("attempt-1");
  const runId = RunId.make("run-1");
  const nativeChildId = ThreadId.make("child-native");
  const appChildId = ThreadId.make("child-app");
  const remoteChildId = ThreadId.make("child-remote");

  const projection = {
    attempts: [{ id: attemptId, runId }],
    subagents: [
      { runId, origin: "provider_native", childThreadId: nativeChildId },
      { runId, origin: "app_owned", childThreadId: appChildId },
      { runId, origin: "app_owned", childThreadId: appChildId }, // duplicate
      {
        runId,
        origin: "app_owned",
        childThreadId: null,
        remoteChild: { environmentId: remoteEnvId, threadId: remoteChildId },
      },
      {
        runId: RunId.make("run-other"),
        origin: "app_owned",
        childThreadId: ThreadId.make("other"),
      },
    ],
  } as unknown as Parameters<typeof collectTurnSubagentChildRefs>[1];

  it("skips provider_native children when positive native otherUsage is present, keeping app_owned", () => {
    const refs = collectTurnSubagentChildRefs(parentRef, projection, {
      runAttemptId: attemptId,
      turnTokenUsage: {
        usageScope: "main_agent",
        usageStatus: "complete",
        hasSubagents: true,
        inputTokens: 500,
        outputTokens: 100,
        otherUsage: { inputTokens: 300, outputTokens: 50 },
      },
    });
    expect(refs).toEqual([
      { environmentId: envId, threadId: appChildId },
      { environmentId: remoteEnvId, threadId: remoteChildId },
    ]);
  });

  it("does NOT skip provider_native children when native otherUsage is zero", () => {
    const refs = collectTurnSubagentChildRefs(parentRef, projection, {
      runAttemptId: attemptId,
      turnTokenUsage: {
        usageScope: "main_agent",
        usageStatus: "complete",
        hasSubagents: true,
        inputTokens: 500,
        outputTokens: 100,
        otherUsage: { inputTokens: 0, outputTokens: 0 },
      },
    });
    expect(refs).toEqual([
      { environmentId: envId, threadId: nativeChildId },
      { environmentId: envId, threadId: appChildId },
      { environmentId: remoteEnvId, threadId: remoteChildId },
    ]);
  });
});
