import type { TurnTokenUsage } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

type Interval = readonly [startMs: number, endMs: number];

const TOOL_STEP_ITEM_TYPES = new Set<string>([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
]);

export type DateTimeLike = DateTime.Utc | string | null | undefined;

export interface ThreadSessionTurnInput {
  readonly status: string;
  readonly startedAt: DateTimeLike;
  readonly completedAt: DateTimeLike;
  readonly turnTokenUsage?: TurnTokenUsage | undefined;
  readonly promptDropped?: true | undefined;
}

export interface ThreadSessionItemInput {
  readonly type: string;
  readonly startedAt?: DateTimeLike;
  readonly completedAt?: DateTimeLike;
}

export interface ThreadSessionStatsInput {
  readonly providerTurns: ReadonlyArray<ThreadSessionTurnInput>;
  readonly turnItems: ReadonlyArray<ThreadSessionItemInput>;
}

export interface ThreadSessionTokenStats {
  readonly hasTokens: boolean;
  readonly totalTokens: number;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly newInputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheHitPercent: number | null;
  readonly otherTokens: number;
}

export interface ThreadSessionTimingBreakdown {
  readonly reasoningMs: number;
  readonly toolMs: number;
  readonly generationMs: number;
  readonly reasoningPercent: number;
  readonly toolPercent: number;
  readonly generationPercent: number;
}

export interface ThreadSessionStats {
  readonly turnCount: number;
  readonly stepCount: number;
  readonly isRunning: boolean;
  readonly totalDurationMs: number;
  readonly tokensPerSecond: number | null;
  readonly timing: ThreadSessionTimingBreakdown | null;
  readonly tokens: ThreadSessionTokenStats;
}

function toEpochMs(value: DateTimeLike): number | null {
  if (value == null) return null;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const ms = DateTime.toEpochMillis(value);
  return Number.isFinite(ms) ? ms : null;
}

function makeInterval(start: DateTimeLike, end: DateTimeLike): Interval | null {
  const startMs = toEpochMs(start);
  const endMs = toEpochMs(end);
  if (startMs === null || endMs === null || endMs <= startMs) return null;
  return [startMs, endMs];
}

function mergeIntervals(intervals: ReadonlyArray<Interval>): Interval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Interval[] = [];
  for (const [start, end] of sorted) {
    const last = merged.at(-1);
    if (!last || start > last[1]) {
      merged.push([start, end]);
    } else if (end > last[1]) {
      merged[merged.length - 1] = [last[0], end];
    }
  }
  return merged;
}

function sumIntervals(intervals: ReadonlyArray<Interval>): number {
  let total = 0;
  for (const [start, end] of intervals) {
    total += Math.max(0, end - start);
  }
  return total;
}

function intersectIntervals(
  source: ReadonlyArray<Interval>,
  bounds: ReadonlyArray<Interval>,
): Interval[] {
  if (source.length === 0 || bounds.length === 0) return [];
  const result: Interval[] = [];
  for (const [s0, s1] of source) {
    for (const [b0, b1] of bounds) {
      if (b1 <= s0) continue;
      if (b0 >= s1) break;
      const start = Math.max(s0, b0);
      const end = Math.min(s1, b1);
      if (end > start) {
        result.push([start, end]);
      }
    }
  }
  return mergeIntervals(result);
}

function subtractIntervals(
  source: ReadonlyArray<Interval>,
  subtrahend: ReadonlyArray<Interval>,
): Interval[] {
  if (source.length === 0 || subtrahend.length === 0) return [...source];
  const result: Interval[] = [];
  for (const [s0, s1] of source) {
    let cursor = s0;
    for (const [b0, b1] of subtrahend) {
      if (b1 <= cursor) continue;
      if (b0 >= s1) break;
      if (b0 > cursor) {
        result.push([cursor, Math.min(b0, s1)]);
      }
      cursor = Math.max(cursor, b1);
      if (cursor >= s1) break;
    }
    if (cursor < s1) {
      result.push([cursor, s1]);
    }
  }
  return result;
}

export function formatCompactTokenCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count < 1_000) return String(Math.round(count));
  if (count < 100_000) {
    return `${(count / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  if (count < 1_000_000) {
    return `${Math.round(count / 1_000)}K`;
  }
  return `${(count / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
}

export function formatCompactDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return "0s";
  const seconds = durationMs / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${seconds.toFixed(1).replace(/\.0$/, "")}s`;
  const totalSeconds = Math.round(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const remSeconds = totalSeconds % 60;
  if (minutes < 60) {
    return remSeconds > 0 ? `${minutes}m${remSeconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h${remMinutes}m` : `${hours}h`;
}

export function computeThreadSessionStats(
  projection: ThreadSessionStatsInput | null | undefined,
): ThreadSessionStats | null {
  if (!projection) return null;

  const deliveredTurns = projection.providerTurns.filter((turn) => turn.promptDropped !== true);
  const stepItems = projection.turnItems.filter((item) => TOOL_STEP_ITEM_TYPES.has(item.type));

  if (deliveredTurns.length === 0 && stepItems.length === 0) {
    return null;
  }

  const isRunning = deliveredTurns.some(
    (turn) => turn.status === "running" || turn.status === "pending",
  );

  // Merge turn intervals so duration is exact even if turns ever overlap.
  const turnIntervalsRaw: Interval[] = [];
  for (const turn of deliveredTurns) {
    const interval = makeInterval(turn.startedAt, turn.completedAt);
    if (interval) turnIntervalsRaw.push(interval);
  }
  const mergedTurnIntervals = mergeIntervals(turnIntervalsRaw);
  const totalDurationMs = sumIntervals(mergedTurnIntervals);

  // Merge reasoning & tool intervals clamped to turn intervals when present.
  const rawReasoningIntervals: Interval[] = [];
  const rawToolIntervals: Interval[] = [];
  for (const item of projection.turnItems) {
    const interval = makeInterval(item.startedAt, item.completedAt);
    if (!interval) continue;
    if (item.type === "reasoning") {
      rawReasoningIntervals.push(interval);
    } else if (TOOL_STEP_ITEM_TYPES.has(item.type)) {
      rawToolIntervals.push(interval);
    }
  }

  const mergedToolAll = mergeIntervals(rawToolIntervals);
  const mergedReasoningAll = mergeIntervals(rawReasoningIntervals);
  const effectiveToolIntervals =
    mergedTurnIntervals.length > 0
      ? intersectIntervals(mergedToolAll, mergedTurnIntervals)
      : mergedToolAll;
  const effectiveReasoningClamped =
    mergedTurnIntervals.length > 0
      ? intersectIntervals(mergedReasoningAll, mergedTurnIntervals)
      : mergedReasoningAll;
  const effectiveReasoningIntervals = subtractIntervals(
    effectiveReasoningClamped,
    effectiveToolIntervals,
  );

  const toolMs = sumIntervals(effectiveToolIntervals);
  const reasoningMs = sumIntervals(effectiveReasoningIntervals);
  const effectiveTotalMs = Math.max(totalDurationMs, toolMs + reasoningMs);
  const generationMs = Math.max(0, effectiveTotalMs - toolMs - reasoningMs);

  let timing: ThreadSessionTimingBreakdown | null = null;
  if (effectiveTotalMs > 0 && (reasoningMs > 0 || toolMs > 0)) {
    const reasoningPercent = Math.round((reasoningMs / effectiveTotalMs) * 100);
    const toolPercent = Math.round((toolMs / effectiveTotalMs) * 100);
    const generationPercent = Math.max(0, 100 - reasoningPercent - toolPercent);
    timing = {
      reasoningMs,
      toolMs,
      generationMs,
      reasoningPercent,
      toolPercent,
      generationPercent,
    };
  }

  // Aggregate real token usage across all delivered turns without fabricating missing cache fields.
  let inputSum = 0;
  let hasInput = false;
  let cachedSum = 0;
  let hasCached = false;
  let inputWithCacheSum = 0;
  let outputSum = 0;
  let hasOutput = false;
  let otherSum = 0;

  let timedOutputTokens = 0;
  const timedOutputTurnIntervals: Interval[] = [];

  for (const turn of deliveredTurns) {
    const usage = turn.turnTokenUsage;
    if (!usage || usage.localCommand || usage.usageStatus === "unavailable") continue;

    if (usage.inputTokens !== undefined) {
      inputSum += usage.inputTokens;
      hasInput = true;
      if (usage.cachedInputTokens !== undefined) {
        cachedSum += usage.cachedInputTokens;
        inputWithCacheSum += usage.inputTokens;
        hasCached = true;
      }
    } else if (usage.cachedInputTokens !== undefined) {
      cachedSum += usage.cachedInputTokens;
      hasCached = true;
    }

    if (usage.outputTokens !== undefined) {
      outputSum += usage.outputTokens;
      hasOutput = true;
      const turnInterval = makeInterval(turn.startedAt, turn.completedAt);
      if (turnInterval && usage.outputTokens > 0) {
        timedOutputTokens += usage.outputTokens;
        timedOutputTurnIntervals.push(turnInterval);
      }
    }

    if (usage.otherUsage) {
      otherSum += usage.otherUsage.inputTokens + usage.otherUsage.outputTokens;
    }
  }

  const totalTokens = (hasInput ? inputSum : 0) + (hasOutput ? outputSum : 0);
  const hasTokens = totalTokens > 0;
  const newInputTokens = hasInput && hasCached ? Math.max(0, inputSum - cachedSum) : null;
  const cacheHitPercent =
    hasCached && inputWithCacheSum > 0
      ? Math.min(100, Math.max(0, Math.round((cachedSum / inputWithCacheSum) * 100)))
      : null;

  let tokensPerSecond: number | null = null;
  if (timedOutputTokens > 0 && timedOutputTurnIntervals.length > 0) {
    const mergedTimedTurns = mergeIntervals(timedOutputTurnIntervals);
    const timedDurationMs = sumIntervals(mergedTimedTurns);
    const toolWithinTimedMs = sumIntervals(intersectIntervals(mergedToolAll, mergedTimedTurns));
    const modelMs = timedDurationMs - toolWithinTimedMs;
    const denominatorMs = modelMs >= 250 ? modelMs : timedDurationMs;
    if (denominatorMs >= 250) {
      const rate = Math.round(timedOutputTokens / (denominatorMs / 1000));
      if (rate >= 1) {
        tokensPerSecond = rate;
      }
    }
  }

  return {
    turnCount: deliveredTurns.length,
    stepCount: stepItems.length,
    isRunning,
    totalDurationMs: effectiveTotalMs,
    tokensPerSecond,
    timing,
    tokens: {
      hasTokens,
      totalTokens,
      inputTokens: hasInput ? inputSum : null,
      cachedInputTokens: hasCached ? cachedSum : null,
      newInputTokens,
      outputTokens: hasOutput ? outputSum : null,
      cacheHitPercent,
      otherTokens: otherSum,
    },
  };
}
