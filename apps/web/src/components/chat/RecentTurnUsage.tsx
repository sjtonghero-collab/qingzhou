import { useGT, T } from "gt-react";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2ThreadProjection,
  ScopedThreadRef,
  TurnTokenUsage,
} from "@t3tools/contracts";
import { ChartNoAxesColumnIcon } from "lucide-react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

export interface SubagentUsageSummary {
  readonly inputTokens?: number | undefined;
  readonly cachedInputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
}

interface RecentTurnUsageProps {
  recent?: boolean;
  turn: { turnTokenUsage?: TurnTokenUsage | undefined; model?: string | undefined } | undefined;
  subagentUsage?: SubagentUsageSummary | undefined;
}

function hasPositiveTokenCount(usage: SubagentUsageSummary | undefined): boolean {
  if (!usage) return false;
  return (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) > 0;
}

/** Sums measured child-thread turns into a single subagent usage summary without fabricating missing splits. */
export function aggregateChildTurnUsages(
  usages: ReadonlyArray<TurnTokenUsage | undefined>,
): SubagentUsageSummary | undefined {
  let inputTokens = 0;
  let hasInput = false;
  let cachedInputTokens = 0;
  let allInputHasCache = true;
  let outputTokens = 0;
  let hasOutput = false;

  for (const usage of usages) {
    if (!usage || usage.localCommand || usage.usageStatus === "unavailable") continue;
    if (usage.inputTokens !== undefined) {
      inputTokens += usage.inputTokens;
      hasInput = true;
      if (usage.cachedInputTokens !== undefined) {
        cachedInputTokens += usage.cachedInputTokens;
      } else {
        allInputHasCache = false;
      }
    }
    if (usage.outputTokens !== undefined) {
      outputTokens += usage.outputTokens;
      hasOutput = true;
    }
  }

  const summary: SubagentUsageSummary = {
    ...(hasInput ? { inputTokens } : {}),
    ...(hasInput && allInputHasCache ? { cachedInputTokens } : {}),
    ...(hasOutput ? { outputTokens } : {}),
  };
  return hasPositiveTokenCount(summary) ? summary : undefined;
}

/** Merges reliable subagent usage from child thread turns and/or provider-native `hasSubagents` + `otherUsage`. */
export function resolveSubagentUsage(
  turnUsage: TurnTokenUsage | undefined,
  childSubagentUsage?: SubagentUsageSummary | undefined,
): SubagentUsageSummary | undefined {
  const child = hasPositiveTokenCount(childSubagentUsage) ? childSubagentUsage : undefined;
  const nativeOther =
    turnUsage?.hasSubagents === true &&
    turnUsage.otherUsage !== undefined &&
    hasPositiveTokenCount(turnUsage.otherUsage)
      ? turnUsage.otherUsage
      : undefined;

  if (!child && !nativeOther) return undefined;
  if (child && !nativeOther) return child;
  if (!child && nativeOther) {
    return {
      inputTokens: nativeOther.inputTokens,
      outputTokens: nativeOther.outputTokens,
    };
  }
  // Combining child turns with unsplit native `otherUsage`: drop cache split so new-input math stays exact.
  return {
    inputTokens: (child!.inputTokens ?? 0) + nativeOther!.inputTokens,
    outputTokens: (child!.outputTokens ?? 0) + nativeOther!.outputTokens,
  };
}

/**
 * Reads loaded child subagent thread projections for a provider turn's run without subscribing.
 * Skips `provider_native` children when `turn.turnTokenUsage.otherUsage` already captures their ledger delta.
 */
export function readTurnSubagentUsage(
  threadRef: ScopedThreadRef | null,
  projection: Pick<OrchestrationV2ThreadProjection, "attempts" | "subagents"> | null | undefined,
  turn: Pick<OrchestrationV2ProviderTurn, "runAttemptId" | "turnTokenUsage"> | undefined,
): SubagentUsageSummary | undefined {
  if (!threadRef || !projection || !turn?.runAttemptId) return undefined;
  const attempt = projection.attempts.find((candidate) => candidate.id === turn.runAttemptId);
  if (!attempt) return undefined;
  const hasNativeOtherUsage =
    turn.turnTokenUsage?.hasSubagents === true && turn.turnTokenUsage.otherUsage !== undefined;

  const seenChildKeys = new Set<string>();
  const childUsages: Array<TurnTokenUsage | undefined> = [];
  for (const subagent of projection.subagents) {
    if (subagent.runId !== attempt.runId) continue;
    if (hasNativeOtherUsage && subagent.origin === "provider_native") continue;
    const childRef: ScopedThreadRef | null =
      subagent.childThreadId !== null
        ? { environmentId: threadRef.environmentId, threadId: subagent.childThreadId }
        : subagent.remoteChild !== undefined
          ? {
              environmentId: subagent.remoteChild.environmentId,
              threadId: subagent.remoteChild.threadId,
            }
          : null;
    if (!childRef) continue;
    const key = `${childRef.environmentId}:${childRef.threadId}`;
    if (seenChildKeys.has(key)) continue;
    seenChildKeys.add(key);
    const childProjection = appAtomRegistry.get(
      environmentThreadDetails.quietThreadAtom(childRef),
    )?.projection;
    if (!childProjection) continue;
    for (const childTurn of childProjection.providerTurns) {
      childUsages.push(childTurn.turnTokenUsage);
    }
  }
  return aggregateChildTurnUsages(childUsages);
}

export function RecentTurnUsage({ recent, turn, subagentUsage }: RecentTurnUsageProps) {
  const gt = useGT();
  const label = recent ? gt("Latest turn usage") : gt("Turn usage");
  const usage = turn?.turnTokenUsage;
  if (!usage || usage.localCommand || usage.usageStatus === "unavailable") return null;

  const newInput =
    usage.inputTokens !== undefined && usage.cachedInputTokens !== undefined
      ? Math.max(0, usage.inputTokens - usage.cachedInputTokens)
      : undefined;
  const resolvedSubagentUsage = resolveSubagentUsage(usage, subagentUsage);
  const nonSubagentOther =
    !usage.hasSubagents && usage.otherUsage && hasPositiveTokenCount(usage.otherUsage)
      ? usage.otherUsage
      : undefined;

  const fields = [
    [
      newInput === undefined ? gt("Input tokens") : gt("New input tokens"),
      newInput ?? usage.inputTokens,
    ],
    [gt("Cache read tokens"), usage.cachedInputTokens],
    [gt("Cache write tokens (included in input)"), usage.cacheCreationTokens],
    [gt("Output tokens"), usage.outputTokens],
    [gt("Reasoning tokens (included in output)"), usage.reasoningTokens],
    [gt("Other agent or compaction input tokens"), nonSubagentOther?.inputTokens],
    [gt("Other agent or compaction output tokens"), nonSubagentOther?.outputTokens],
  ] as const;

  const subagentParts: string[] = [];
  if (resolvedSubagentUsage) {
    const subNewInput =
      resolvedSubagentUsage.inputTokens !== undefined &&
      resolvedSubagentUsage.cachedInputTokens !== undefined
        ? Math.max(0, resolvedSubagentUsage.inputTokens - resolvedSubagentUsage.cachedInputTokens)
        : undefined;
    if (subNewInput !== undefined) {
      subagentParts.push(gt("New {count}", { count: subNewInput.toLocaleString() }));
    } else if (resolvedSubagentUsage.inputTokens !== undefined) {
      subagentParts.push(
        gt("In {count}", { count: resolvedSubagentUsage.inputTokens.toLocaleString() }),
      );
    }
    if (resolvedSubagentUsage.cachedInputTokens !== undefined) {
      subagentParts.push(
        gt("Cache {count}", { count: resolvedSubagentUsage.cachedInputTokens.toLocaleString() }),
      );
    }
    if (resolvedSubagentUsage.outputTokens !== undefined) {
      subagentParts.push(
        gt("Out {count}", { count: resolvedSubagentUsage.outputTokens.toLocaleString() }),
      );
    }
  }

  const models = usage.models?.join("、") || turn?.model || gt("Model not reported");
  return (
    <div className="shrink-0 [-webkit-app-region:no-drag]">
      <Popover>
        <PopoverTrigger
          aria-label={label}
          title={label}
          render={<Button size="icon-sm" variant="ghost-muted" />}
        >
          <ChartNoAxesColumnIcon />
        </PopoverTrigger>
        <PopoverPopup width="sm" padding="compact" align="end">
          <PopoverTitle>{label}</PopoverTitle>
          <p className="mt-1 break-words text-xs text-muted-foreground">{models}</p>
          {usage.usageStatus === "partial" ? (
            <p className="mt-1 text-xs text-muted-foreground">
              <T>The provider reported partial usage.</T>
            </p>
          ) : null}
          <dl className="mt-2 text-xs">
            {fields.map(([fieldLabel, count]) =>
              count === undefined ? null : (
                <div key={fieldLabel} className="flex justify-between gap-2 py-1">
                  <dt>{fieldLabel}</dt>
                  <dd className="tabular-nums">{count.toLocaleString()}</dd>
                </div>
              ),
            )}
          </dl>
          {subagentParts.length > 0 ? (
            <div
              data-subagent-usage-row="true"
              className="mt-2 flex items-baseline justify-between gap-2 border-t border-border/60 pt-2 text-xs"
            >
              <span className="shrink-0 font-medium text-muted-foreground">{gt("Subagent")}</span>
              <span className="text-end tabular-nums">{subagentParts.join(" · ")}</span>
            </div>
          ) : null}
        </PopoverPopup>
      </Popover>
    </div>
  );
}
