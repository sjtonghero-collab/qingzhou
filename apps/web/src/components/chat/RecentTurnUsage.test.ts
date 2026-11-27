import type { TurnTokenUsage } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { aggregateChildTurnUsages, resolveSubagentUsage } from "./RecentTurnUsage";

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
