import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  computeThreadSessionStats,
  formatCompactDuration,
  formatCompactTokenCount,
  type ThreadSessionStatsInput,
} from "./threadSessionStats";

export interface ThreadSessionStatsDockProps {
  readonly projection: ThreadSessionStatsInput | null | undefined;
  /** "dock" renders its own centered row; "inline" renders only the pill for a host row. */
  readonly variant?: "dock" | "inline";
  readonly className?: string;
}

/**
 * Centered dock pill rendered directly below the chat composer with two click-to-open popovers:
 * 1. "Session overview" (turns, steps, output speed, reasoning/tool/generation time split)
 * 2. "Tokens & cache" (total tokens, cache read, hit rate, input/output split)
 */
export function ThreadSessionStatsDock({
  projection,
  variant = "dock",
  className,
}: ThreadSessionStatsDockProps) {
  const gt = useGT();
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [tokensOpen, setTokensOpen] = useState(false);

  const stats = computeThreadSessionStats(projection);

  if (!stats) {
    return null;
  }

  const { tokens, timing } = stats;

  return (
    <div
      data-thread-session-stats-dock="true"
      data-variant={variant}
      className={cn(
        "pointer-events-auto flex min-w-0 justify-center",
        variant === "dock" && "pt-1.5 pb-0.5",
        className,
      )}
    >
      <div className="inline-flex max-w-full items-center gap-0.5 rounded-full border border-border/70 bg-background/90 p-0.5 font-mono text-3xs shadow-xs/5 backdrop-blur-xs">
        <Popover
          open={overviewOpen}
          onOpenChange={(next) => {
            setOverviewOpen(next);
            if (next) setTokensOpen(false);
          }}
        >
          <PopoverTrigger
            openOnHover
            delay={200}
            closeDelay={150}
            data-session-stats-trigger="overview"
            render={
              <button
                type="button"
                className={cn(
                  "inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-0.5 leading-4 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  overviewOpen
                    ? "bg-secondary text-foreground"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              />
            }
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                stats.isRunning ? "animate-pulse bg-info" : "bg-success",
              )}
            />
            <span className="truncate tabular-nums">
              {stats.tokensPerSecond !== null
                ? gt("{turns} turns · {steps} steps · {rate} tok/s", {
                    turns: stats.turnCount,
                    steps: stats.stepCount,
                    rate: stats.tokensPerSecond,
                  })
                : gt("{turns} turns · {steps} steps", {
                    turns: stats.turnCount,
                    steps: stats.stepCount,
                  })}
            </span>
          </PopoverTrigger>
          <PopoverPopup side="top" align="center" sideOffset={8} padding="none" width="md">
            <div data-session-stats-popover="overview" className="flex flex-col gap-2.5 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  <T>Session overview</T>
                </span>
                {stats.tokensPerSecond !== null ? (
                  <span className="rounded-full bg-success/15 px-2 py-0.5 font-mono text-3xs font-semibold text-success tabular-nums">
                    {gt("Avg {rate} tok/s", { rate: stats.tokensPerSecond })}
                  </span>
                ) : null}
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <div className="text-3xs text-muted-foreground">
                    <T>Turns</T>
                  </div>
                  <div className="font-mono text-sm font-bold text-foreground tabular-nums">
                    {stats.turnCount}
                  </div>
                </div>
                <div>
                  <div className="text-3xs text-muted-foreground">
                    <T>Steps</T>
                  </div>
                  <div className="font-mono text-sm font-bold text-foreground tabular-nums">
                    {stats.stepCount}
                  </div>
                </div>
                <div>
                  <div className="text-3xs text-muted-foreground">
                    <T>Duration</T>
                  </div>
                  <div className="font-mono text-sm font-bold text-foreground tabular-nums">
                    {stats.totalDurationMs > 0 ? formatCompactDuration(stats.totalDurationMs) : "-"}
                  </div>
                </div>
              </div>

              {timing ? (
                <div className="flex flex-col gap-1.5 border-t border-border/65 pt-2">
                  <div className="text-3xs text-muted-foreground">
                    <T>Time breakdown</T>
                  </div>
                  <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-foreground/10">
                    {timing.reasoningPercent > 0 ? (
                      <span
                        className="h-full bg-warning"
                        style={{ width: `${timing.reasoningPercent}%` }}
                      />
                    ) : null}
                    {timing.toolPercent > 0 ? (
                      <span
                        className="h-full bg-info"
                        style={{ width: `${timing.toolPercent}%` }}
                      />
                    ) : null}
                    {timing.generationPercent > 0 ? (
                      <span
                        className="h-full bg-success"
                        style={{ width: `${timing.generationPercent}%` }}
                      />
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-3xs text-muted-foreground tabular-nums">
                    {timing.reasoningMs > 0 ? (
                      <span className="inline-flex items-center gap-1">
                        <span aria-hidden="true" className="size-1.5 rounded-xs bg-warning" />
                        {gt("Thinking {percent}% ({duration})", {
                          percent: timing.reasoningPercent,
                          duration: formatCompactDuration(timing.reasoningMs),
                        })}
                      </span>
                    ) : null}
                    {timing.toolMs > 0 ? (
                      <span className="inline-flex items-center gap-1">
                        <span aria-hidden="true" className="size-1.5 rounded-xs bg-info" />
                        {gt("Tools {percent}% ({duration})", {
                          percent: timing.toolPercent,
                          duration: formatCompactDuration(timing.toolMs),
                        })}
                      </span>
                    ) : null}
                    {timing.generationMs > 0 ? (
                      <span className="inline-flex items-center gap-1">
                        <span aria-hidden="true" className="size-1.5 rounded-xs bg-success" />
                        {gt("Response {percent}% ({duration})", {
                          percent: timing.generationPercent,
                          duration: formatCompactDuration(timing.generationMs),
                        })}
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          </PopoverPopup>
        </Popover>

        {tokens.hasTokens ? (
          <>
            <span aria-hidden="true" className="h-3 w-px shrink-0 bg-border/80" />
            <Popover
              open={tokensOpen}
              onOpenChange={(next) => {
                setTokensOpen(next);
                if (next) setOverviewOpen(false);
              }}
            >
              <PopoverTrigger
                openOnHover
                delay={200}
                closeDelay={150}
                data-session-stats-trigger="tokens"
                render={
                  <button
                    type="button"
                    className={cn(
                      "inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 leading-4 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      tokensOpen
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  />
                }
              >
                <span className="truncate tabular-nums">
                  {tokens.cacheHitPercent !== null
                    ? gt("{total} tokens · cache {hit}%", {
                        total: formatCompactTokenCount(tokens.totalTokens),
                        hit: tokens.cacheHitPercent,
                      })
                    : gt("{total} tokens", {
                        total: formatCompactTokenCount(tokens.totalTokens),
                      })}
                </span>
              </PopoverTrigger>
              <PopoverPopup side="top" align="center" sideOffset={8} padding="none" width="md">
                <div data-session-stats-popover="tokens" className="flex flex-col gap-2.5 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      <T>Tokens &amp; cache</T>
                    </span>
                    {tokens.cacheHitPercent !== null ? (
                      <span className="rounded-full bg-warning/15 px-2 py-0.5 font-mono text-3xs font-semibold text-warning-foreground tabular-nums">
                        {gt("Hit {percent}%", { percent: tokens.cacheHitPercent })}
                      </span>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <div className="text-3xs text-muted-foreground">
                        <T>Session total</T>
                      </div>
                      <div className="font-mono text-lg font-bold tracking-tight text-foreground tabular-nums">
                        {formatCompactTokenCount(tokens.totalTokens)}
                      </div>
                    </div>
                    <div>
                      <div className="text-3xs text-muted-foreground">
                        <T>Cache read</T>
                      </div>
                      <div className="font-mono text-lg font-bold tracking-tight text-foreground tabular-nums">
                        {tokens.cachedInputTokens !== null
                          ? formatCompactTokenCount(tokens.cachedInputTokens)
                          : "-"}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-border/65 pt-2 font-mono text-2xs text-muted-foreground tabular-nums">
                    <span>
                      {tokens.inputTokens !== null ? (
                        tokens.newInputTokens !== null ? (
                          <T>
                            Input <Var>{formatCompactTokenCount(tokens.inputTokens)}</Var> (new{" "}
                            <Var>{formatCompactTokenCount(tokens.newInputTokens)}</Var>)
                          </T>
                        ) : (
                          <T>
                            Input <Var>{formatCompactTokenCount(tokens.inputTokens)}</Var>
                          </T>
                        )
                      ) : null}
                    </span>
                    <span>
                      {tokens.outputTokens !== null ? (
                        <T>
                          Output <Var>{formatCompactTokenCount(tokens.outputTokens)}</Var>
                        </T>
                      ) : null}
                    </span>
                  </div>

                  {tokens.otherTokens > 0 ? (
                    <div className="flex items-center justify-between gap-2 font-mono text-3xs text-muted-foreground tabular-nums">
                      <span>
                        <T>Subagent / other</T>
                      </span>
                      <span>{formatCompactTokenCount(tokens.otherTokens)}</span>
                    </div>
                  ) : null}
                </div>
              </PopoverPopup>
            </Popover>
          </>
        ) : null}
      </div>
    </div>
  );
}
