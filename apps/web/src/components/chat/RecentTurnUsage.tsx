import { useAtomValue } from "@effect/atom-react";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2ThreadProjection,
  ScopedThreadRef,
  TurnTokenUsage,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { ChartNoAxesColumnIcon } from "lucide-react";

import { environmentThreadDetails } from "../../state/threads";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

export interface SubagentUsageSummary {
  readonly inputTokens?: number | undefined;
  readonly cachedInputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
}

type TurnUsageTarget = {
  readonly id?: string | undefined;
  readonly turnTokenUsage?: TurnTokenUsage | undefined;
  readonly model?: string | undefined;
};

interface RecentTurnUsageProps {
  recent?: boolean;
  threadRef?: ScopedThreadRef | null | undefined;
  turn: TurnUsageTarget | undefined;
  /** Optional explicit override used in tests when child thread atoms are not mounted. */
  subagentUsage?: SubagentUsageSummary | undefined;
}

function hasPositiveTokenCount(usage: SubagentUsageSummary | undefined): boolean {
  if (!usage) return false;
  return (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) > 0;
}

function hasNativeSubagentOtherUsage(turnUsage: TurnTokenUsage | undefined): boolean {
  return turnUsage?.hasSubagents === true && hasPositiveTokenCount(turnUsage.otherUsage);
}

function equalSubagentUsage(
  a: SubagentUsageSummary | undefined,
  b: SubagentUsageSummary | undefined,
): boolean {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.inputTokens === b.inputTokens &&
      a.cachedInputTokens === b.cachedInputTokens &&
      a.outputTokens === b.outputTokens)
  );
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
  const nativeOther = hasNativeSubagentOtherUsage(turnUsage) ? turnUsage!.otherUsage : undefined;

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
 * Collects deduplicated child thread refs for a provider turn's run.
 * Skips `provider_native` children only when `turn.turnTokenUsage` already carries positive native `otherUsage`.
 */
export function collectTurnSubagentChildRefs(
  threadRef: ScopedThreadRef | null | undefined,
  projection: Pick<OrchestrationV2ThreadProjection, "attempts" | "subagents"> | null | undefined,
  turn: Pick<OrchestrationV2ProviderTurn, "runAttemptId" | "turnTokenUsage"> | undefined,
): ReadonlyArray<ScopedThreadRef> {
  if (!threadRef || !projection || !turn?.runAttemptId) return [];
  const attempt = projection.attempts.find((candidate) => candidate.id === turn.runAttemptId);
  if (!attempt) return [];
  const skipNativeChildren = hasNativeSubagentOtherUsage(turn.turnTokenUsage);

  const seenChildKeys = new Set<string>();
  const childRefs: ScopedThreadRef[] = [];
  for (const subagent of projection.subagents) {
    if (subagent.runId !== attempt.runId) continue;
    if (skipNativeChildren && subagent.origin === "provider_native") continue;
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
    childRefs.push(childRef);
  }
  return childRefs;
}

const EMPTY_PROVIDER_TURN_ATOM = Atom.make<OrchestrationV2ProviderTurn | undefined>(undefined).pipe(
  Atom.withLabel("web-thread-provider-turn:empty"),
);

const providerTurnAtomFamily = Atom.family((serializedKey: string) => {
  const { threadRef, providerTurnId } = JSON.parse(serializedKey) as {
    readonly threadRef: ScopedThreadRef;
    readonly providerTurnId: string;
  };
  return Atom.make((get): OrchestrationV2ProviderTurn | undefined =>
    get(environmentThreadDetails.quietThreadAtom(threadRef))?.projection.providerTurns.find(
      (candidate) => candidate.id === providerTurnId,
    ),
  ).pipe(Atom.withLabel(`web-thread-provider-turn:${serializedKey}`));
});

/** Narrow selector for one provider turn so historical rows do not re-render on unrelated thread ticks. */
export function useThreadProviderTurn(
  threadRef: ScopedThreadRef | null,
  providerTurnId: string | undefined,
): OrchestrationV2ProviderTurn | undefined {
  return useAtomValue(
    threadRef !== null && providerTurnId !== undefined
      ? providerTurnAtomFamily(JSON.stringify({ threadRef, providerTurnId }))
      : EMPTY_PROVIDER_TURN_ATOM,
  );
}

const EMPTY_SUBAGENT_USAGE_ATOM = Atom.make<SubagentUsageSummary | undefined>(undefined).pipe(
  Atom.withLabel("web-turn-subagent-usage:empty"),
);

const turnSubagentUsageAtomFamily = Atom.family((serializedKey: string) => {
  const { threadRef, providerTurnId } = JSON.parse(serializedKey) as {
    readonly threadRef: ScopedThreadRef;
    readonly providerTurnId: string;
  };
  let previous: SubagentUsageSummary | undefined;
  return Atom.make((get): SubagentUsageSummary | undefined => {
    const projection = get(environmentThreadDetails.quietThreadAtom(threadRef))?.projection;
    const turn = projection?.providerTurns.find((candidate) => candidate.id === providerTurnId);
    const childRefs = collectTurnSubagentChildRefs(threadRef, projection, turn);
    if (childRefs.length === 0) {
      previous = undefined;
      return undefined;
    }
    const childUsages: Array<TurnTokenUsage | undefined> = [];
    for (const childRef of childRefs) {
      const childProjection = get(environmentThreadDetails.quietThreadAtom(childRef))?.projection;
      if (!childProjection) continue;
      for (const childTurn of childProjection.providerTurns) {
        childUsages.push(childTurn.turnTokenUsage);
      }
    }
    const next = aggregateChildTurnUsages(childUsages);
    if (equalSubagentUsage(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`web-turn-subagent-usage:${serializedKey}`));
});

function RecentTurnUsagePopoverContent({
  label,
  threadRef,
  turn,
  usage,
  explicitSubagentUsage,
}: {
  readonly label: string;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly turn: TurnUsageTarget;
  readonly usage: TurnTokenUsage;
  readonly explicitSubagentUsage?: SubagentUsageSummary | undefined;
}) {
  const gt = useGT();
  const liveChildSubagentUsage = useAtomValue(
    explicitSubagentUsage === undefined && threadRef != null && turn.id !== undefined
      ? turnSubagentUsageAtomFamily(JSON.stringify({ threadRef, providerTurnId: turn.id }))
      : EMPTY_SUBAGENT_USAGE_ATOM,
  );
  const childSubagentUsage = explicitSubagentUsage ?? liveChildSubagentUsage;

  const newInput =
    usage.inputTokens !== undefined && usage.cachedInputTokens !== undefined
      ? Math.max(0, usage.inputTokens - usage.cachedInputTokens)
      : undefined;
  const resolvedSubagentUsage = resolveSubagentUsage(usage, childSubagentUsage);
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

  const models = usage.models?.join("、") || turn.model || gt("Model not reported");
  return (
    <>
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
    </>
  );
}

export function RecentTurnUsage({ recent, threadRef, turn, subagentUsage }: RecentTurnUsageProps) {
  const gt = useGT();
  const label = recent ? gt("Latest turn usage") : gt("Turn usage");
  const usage = turn?.turnTokenUsage;
  if (!turn || !usage || usage.localCommand || usage.usageStatus === "unavailable") return null;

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
          <RecentTurnUsagePopoverContent
            label={label}
            threadRef={threadRef}
            turn={turn}
            usage={usage}
            explicitSubagentUsage={subagentUsage}
          />
        </PopoverPopup>
      </Popover>
    </div>
  );
}
