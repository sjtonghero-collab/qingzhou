import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  computeThreadSessionStats,
  formatCompactDuration,
  formatCompactTokenCount,
  type ThreadSessionItemInput,
  type ThreadSessionTurnInput,
} from "./threadSessionStats";

const dt = (iso: string) => DateTime.makeUnsafe(iso);

function makeTurn(overrides: Partial<ThreadSessionTurnInput> = {}): ThreadSessionTurnInput {
  return {
    status: "completed",
    startedAt: dt("2026-11-28T10:00:00.000Z"),
    completedAt: dt("2026-11-28T10:00:20.000Z"),
    ...overrides,
  };
}

function makeItem(type: string, startIso: string, endIso: string): ThreadSessionItemInput {
  return {
    type,
    startedAt: dt(startIso),
    completedAt: dt(endIso),
  };
}

describe("threadSessionStats", () => {
  it("formats compact token counts and durations cleanly", () => {
    expect(formatCompactTokenCount(842)).toBe("842");
    expect(formatCompactTokenCount(42_800)).toBe("42.8K");
    expect(formatCompactTokenCount(128_400)).toBe("128K");
    expect(formatCompactTokenCount(1_240_000)).toBe("1.24M");

    expect(formatCompactDuration(4_200)).toBe("4.2s");
    expect(formatCompactDuration(48_200)).toBe("48.2s");
    expect(formatCompactDuration(134_000)).toBe("2m14s");
  });

  it("merges overlapping tool intervals, splits timing accurately, and computes token/cache stats", () => {
    const stats = computeThreadSessionStats({
      providerTurns: [
        makeTurn({
          startedAt: dt("2026-11-28T10:00:00.000Z"),
          completedAt: dt("2026-11-28T10:00:20.000Z"), // 20s
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 20_000,
            cachedInputTokens: 16_000,
            outputTokens: 1_000,
          },
        }),
        makeTurn({
          startedAt: dt("2026-11-28T10:01:00.000Z"),
          completedAt: dt("2026-11-28T10:01:10.000Z"), // 10s
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 10_000,
            cachedInputTokens: 8_000,
            outputTokens: 500,
            otherUsage: { inputTokens: 300, outputTokens: 200 },
          },
        }),
      ],
      turnItems: [
        // 5s reasoning
        makeItem("reasoning", "2026-11-28T10:00:00.000Z", "2026-11-28T10:00:05.000Z"),
        // Two overlapping parallel tool calls covering 10:00:05 - 10:00:15 = 10s union (not 18s!)
        makeItem("command_execution", "2026-11-28T10:00:05.000Z", "2026-11-28T10:00:13.000Z"),
        makeItem("file_change", "2026-11-28T10:00:07.000Z", "2026-11-28T10:00:15.000Z"),
        // Non-step item shouldn't count as a tool step
        makeItem("assistant_message", "2026-11-28T10:00:15.000Z", "2026-11-28T10:00:20.000Z"),
      ],
    });

    expect(stats).not.toBeNull();
    expect(stats!.turnCount).toBe(2);
    expect(stats!.stepCount).toBe(2);
    expect(stats!.totalDurationMs).toBe(30_000);
    // Tool time = 10s; remaining model time = 20s; output = 1500 tokens -> 75 tok/s
    expect(stats!.tokensPerSecond).toBe(75);
    expect(stats!.timing).toEqual({
      reasoningMs: 5_000,
      toolMs: 10_000,
      generationMs: 15_000,
      reasoningPercent: 17,
      toolPercent: 33,
      generationPercent: 50,
    });
    expect(stats!.tokens).toEqual({
      hasTokens: true,
      totalTokens: 31_500,
      inputTokens: 30_000,
      cachedInputTokens: 24_000,
      newInputTokens: 6_000,
      outputTokens: 1_500,
      cacheHitPercent: 80,
      otherTokens: 500,
    });
  });

  it("omits cache hit percent when turns do not report cachedInputTokens", () => {
    const stats = computeThreadSessionStats({
      providerTurns: [
        makeTurn({
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 5_000,
            outputTokens: 400,
          },
        }),
      ],
      turnItems: [],
    });

    expect(stats?.tokens.cacheHitPercent).toBeNull();
    expect(stats?.tokens.cachedInputTokens).toBeNull();
    expect(stats?.tokens.totalTokens).toBe(5_400);
  });
});
