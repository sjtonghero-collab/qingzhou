import type {
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { type LimitPoolWindow, remainingPercent } from "@t3tools/shared/usageLimits";
import { formatDuration, formatResetsIn, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { useGT, useLocale, useMessages } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  type AntigravityQuotaBucket,
  type AntigravityQuotaEntry,
  getAntigravityQuotaSnapshot,
  getEmptyAntigravityQuotaSnapshot,
  refreshAntigravityAccountQuota,
  subscribeAntigravityQuota,
} from "./antigravityQuotaStore";
import { formatContextWindowCompactionMessage } from "./compaction.logic";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  nextPoolReset,
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

export interface ThreadDetailsUsageInput {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
}

type UsageTone = "error" | "warning" | null;

function limitTone(left: number): UsageTone {
  if (left <= 10) return "error";
  if (left <= 20) return "warning";
  return null;
}

function formatQueriedClock(iso: string): string | null {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatBucketResetShort(
  bucket: AntigravityQuotaBucket | undefined,
  now: number,
  m: ReturnType<typeof useMessages>,
): string | null {
  if (!bucket?.resetsAt) return null;
  const resetsAt = Date.parse(bucket.resetsAt);
  if (!Number.isFinite(resetsAt) || resetsAt <= now) return null;
  return formatDuration(resetsAt - now, m);
}

function formatQuotaError(reason: string, gt: ReturnType<typeof useGT>): string {
  switch (reason) {
    case "not_signed_in":
      return gt("Sign in to this account first");
    case "auth_expired":
      return gt("Session expired; sign in again");
    case "cli_not_found":
      return gt("Official agy CLI not found");
    case "timeout":
      return gt("Quota check timed out");
    default:
      return gt("Could not read quota");
  }
}

function doNotSubscribeAntigravity() {
  return () => {};
}

function AntigravityAccountQuotaCard({
  provider,
  isCurrent,
  entry,
  refreshing,
  errorReason,
  now,
}: {
  readonly provider: ServerProvider;
  readonly isCurrent: boolean;
  readonly entry: AntigravityQuotaEntry | undefined;
  readonly refreshing: boolean;
  readonly errorReason: string | undefined;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const accountLabel = provider.displayName?.trim() || String(provider.instanceId);
  const geminiPool = entry?.pools.find((pool) => pool.id === "gemini") ?? entry?.pools[0];
  const claudePool = entry?.pools.find((pool) => pool.id === "claude");
  const fiveHour = geminiPool?.buckets.find((bucket) => bucket.window === "5h");
  const weekly = geminiPool?.buckets.find((bucket) => bucket.window === "weekly");
  const claudeFiveHour = claudePool?.buckets.find((bucket) => bucket.window === "5h");
  const claudeWeekly = claudePool?.buckets.find((bucket) => bucket.window === "weekly");
  const resetShort = formatBucketResetShort(fiveHour, now, m);
  const queriedClock = entry ? formatQueriedClock(entry.queriedAt) : null;

  const metricTooltip = (
    <div className="flex flex-col gap-0.5 text-xs">
      <span className="font-medium text-foreground">{accountLabel}</span>
      {fiveHour ? (
        <span className="text-muted-foreground">
          {gt("Gemini 5h: {left}% left", { left: fiveHour.remainingPercent })}
          {fiveHour.resetsAt && Date.parse(fiveHour.resetsAt) > now
            ? ` · ${formatUpcomingTimestamp(fiveHour.resetsAt, timestampFormat, now, undefined, m)}`
            : ""}
        </span>
      ) : null}
      {weekly ? (
        <span className="text-muted-foreground">
          {gt("Gemini weekly: {left}% left", { left: weekly.remainingPercent })}
          {weekly.resetsAt && Date.parse(weekly.resetsAt) > now
            ? ` · ${formatUpcomingTimestamp(weekly.resetsAt, timestampFormat, now, undefined, m)}`
            : ""}
        </span>
      ) : null}
      {claudeFiveHour || claudeWeekly ? (
        <span className="text-muted-foreground">
          {claudeFiveHour && claudeWeekly
            ? gt("Claude pool: 5h {fiveHour}% · Weekly {weekly}%", {
                fiveHour: claudeFiveHour.remainingPercent,
                weekly: claudeWeekly.remainingPercent,
              })
            : claudeFiveHour
              ? gt("Claude 5h: {left}% left", { left: claudeFiveHour.remainingPercent })
              : gt("Claude weekly: {left}% left", { left: claudeWeekly?.remainingPercent ?? 0 })}
        </span>
      ) : null}
      {queriedClock ? (
        <span className="text-muted-foreground">
          {gt("Checked at {time}", { time: queriedClock })}
        </span>
      ) : null}
    </div>
  );

  return (
    <div
      data-antigravity-quota-card={provider.instanceId}
      className={cn(
        "rounded-lg border bg-muted/25 px-2 py-1.5",
        isCurrent ? "border-info/40" : "border-border/70",
      )}
    >
      <div className="flex items-center justify-between gap-1.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              isCurrent ? "bg-info" : "bg-muted-foreground/45",
            )}
          />
          <span className="truncate text-xs font-medium text-foreground/90">{accountLabel}</span>
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          {resetShort ? (
            <span className="font-mono text-3xs text-muted-foreground tabular-nums">
              {resetShort}
            </span>
          ) : queriedClock ? (
            <span className="font-mono text-3xs text-muted-foreground tabular-nums">
              {queriedClock}
            </span>
          ) : null}
          <SharedTooltipTrigger
            label={
              refreshing
                ? gt("Checking {account} quota…", { account: accountLabel })
                : gt("Refresh {account} quota", { account: accountLabel })
            }
            side="left"
            render={
              <button
                type="button"
                disabled={refreshing}
                aria-label={gt("Refresh {account} quota", { account: accountLabel })}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-wait disabled:opacity-60"
                onClick={() => {
                  void refreshAntigravityAccountQuota(String(provider.instanceId));
                }}
              />
            }
          >
            <RefreshCwIcon
              aria-hidden="true"
              className={cn("size-3", refreshing && "animate-spin text-info")}
            />
          </SharedTooltipTrigger>
        </div>
      </div>

      {fiveHour || weekly ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <div
                tabIndex={0}
                className="mt-1.5 grid cursor-default grid-cols-2 gap-1.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            {[
              { id: "5h", label: gt("5h left"), bucket: fiveHour },
              { id: "weekly", label: gt("Weekly"), bucket: weekly },
            ].map((item) => {
              const left = item.bucket?.remainingPercent;
              const tone = left !== undefined ? limitTone(left) : null;
              return (
                <div key={item.id} className="rounded-md bg-background/55 px-1.5 py-1">
                  <div className="flex items-baseline justify-between gap-1">
                    <span className="truncate text-3xs text-muted-foreground">{item.label}</span>
                    <span
                      className={cn(
                        "font-mono text-xs font-semibold tabular-nums",
                        tone === "error"
                          ? "text-error-foreground"
                          : tone === "warning"
                            ? "text-warning-foreground"
                            : "text-foreground/90",
                      )}
                    >
                      {left !== undefined ? `${left}%` : "-"}
                    </span>
                  </div>
                  <div className="mt-1 h-[3px] w-full overflow-hidden rounded-full bg-muted-foreground/20">
                    {left !== undefined && left > 0 ? (
                      <div
                        className={cn(
                          "h-full rounded-full transition-[width] duration-200",
                          tone === "error"
                            ? "bg-error"
                            : tone === "warning"
                              ? "bg-warning"
                              : item.id === "5h" && isCurrent
                                ? "bg-info"
                                : "bg-foreground/70",
                        )}
                        style={{ width: `${left}%` }}
                      />
                    ) : null}
                  </div>
                </div>
              );
            })}
          </TooltipTrigger>
          <TooltipPopup side="left" sideOffset={16}>
            {metricTooltip}
          </TooltipPopup>
        </Tooltip>
      ) : (
        <p className="mt-1 text-2xs text-muted-foreground">
          {refreshing
            ? gt("Checking quota…")
            : errorReason
              ? formatQuotaError(errorReason, gt)
              : gt("Click refresh to check quota")}
        </p>
      )}
      {errorReason && (fiveHour || weekly) ? (
        <p className="mt-1 text-3xs text-warning-foreground">{formatQuotaError(errorReason, gt)}</p>
      ) : null}
    </div>
  );
}

/** The selected provider's limit windows plus independent Antigravity account quota cards. */
export function ThreadDetailsUsage({
  providerInstanceId,
  model,
  providers,
  sources,
}: Omit<ThreadDetailsUsageInput, "contextWindow">) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const quotas = resolveThreadHttpQuotas(providerInstanceId, sources);
  const antigravityProviders = providers.filter(
    (provider) => provider.driver === "antigravity" && provider.enabled,
  );
  const antigravitySnapshot = useSyncExternalStore(
    antigravityProviders.length > 0 ? subscribeAntigravityQuota : doNotSubscribeAntigravity,
    antigravityProviders.length > 0
      ? getAntigravityQuotaSnapshot
      : getEmptyAntigravityQuotaSnapshot,
    getEmptyAntigravityQuotaSnapshot,
  );

  if (!resolved && quotas.length === 0 && antigravityProviders.length === 0) return null;

  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title={gt("Usage limits")}
      showHeading={antigravityProviders.length > 0}
    >
      <div className="flex flex-col gap-1.5 text-xs">
        {resolved || quotas.length > 0 ? (
          <div className="flex flex-col">
            {resolved?.kind === "pool"
              ? resolved.windows.map((window) => (
                  <PoolRow key={window.id} window={window} now={now} />
                ))
              : resolved &&
                (quotas.length === 0 || limitsNotice(resolved.limits) === null) && (
                  <InstanceRows limits={resolved.limits} now={now} />
                )}
            {quotas.map(({ key, accountLabel, window }) => (
              <LimitRow key={key} window={window} now={now} accountLabel={accountLabel} />
            ))}
          </div>
        ) : null}

        {antigravityProviders.length > 0 ? (
          <div className="flex flex-col gap-1.5 px-1">
            {antigravityProviders.map((provider) => {
              const id = String(provider.instanceId);
              return (
                <AntigravityAccountQuotaCard
                  key={id}
                  provider={provider}
                  isCurrent={provider.instanceId === providerInstanceId}
                  entry={antigravitySnapshot.entries[id]}
                  refreshing={antigravitySnapshot.refreshingIds.has(id)}
                  errorReason={antigravitySnapshot.errorsByInstance[id]}
                  now={now}
                />
              );
            })}
          </div>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

function InstanceRows({
  limits,
  now,
}: {
  readonly limits: ServerProviderUsageLimits;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const notice = limitsNotice(limits, m);
  if (notice) {
    return (
      <CleanLimitRow
        label={gt("Limits", { $context: "usage limits row label" })}
        value={gt("Unavailable")}
        tone={null}
        mutedValue
        tooltip={<span className="text-foreground">{notice}</span>}
      />
    );
  }
  return limits.windows.map((window) => <LimitRow key={window.id} window={window} now={now} />);
}

/** The thread's context window. The bar fills as context is used; the tick marks auto-compaction. */
export function ThreadDetailsContext({ usage }: { readonly usage: ContextWindowSnapshot }) {
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const used =
    maxTokens !== null && usage.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, usage.usedPercentage)))
      : null;
  const threshold = usage.autoCompactThreshold ?? null;
  const tick =
    maxTokens !== null && threshold !== null && threshold > 0 && threshold < maxTokens
      ? (threshold / maxTokens) * 100
      : null;
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const usedTokens = formatContextWindowTokens(usage.usedTokens);
  return (
    <ThreadDetailsSection
      headingId="thread-details-context-heading"
      title={gt("Context window")}
      showHeading={false}
    >
      <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
        <UsageRow
          label={gt("Context", { $context: "context window row label" })}
          fill={used}
          tone={used === null ? null : used >= 90 ? "error" : used >= 80 ? "warning" : null}
          tick={tick}
          muted
          value={
            maxTokens !== null
              ? `${usedTokens} / ${formatContextWindowTokens(maxTokens)}`
              : usedTokens
          }
          ariaValue={
            used !== null
              ? gt("{used}% used", { used })
              : gt("{usedTokens} tokens used", { usedTokens })
          }
          tooltip={
            <>
              <span className="text-foreground">
                {used !== null
                  ? gt("Context: {used}% used", { used })
                  : gt("Context: {usedTokens} tokens used", { usedTokens })}
              </span>
              {maxTokens !== null ? (
                <span className="text-muted-foreground">
                  {gt("{used} of {max} tokens", {
                    used: usage.usedTokens.toLocaleString(locale),
                    max: maxTokens.toLocaleString(locale),
                  })}
                </span>
              ) : null}
              {threshold !== null && threshold > 0 ? (
                <span className="text-muted-foreground">
                  {formatContextWindowCompactionMessage(threshold, m)}
                </span>
              ) : null}
            </>
          }
        />
      </div>
    </ThreadDetailsSection>
  );
}

function LimitRow({
  window,
  now,
  accountLabel,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
  readonly accountLabel?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const left = remainingPercent(window);
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const resetSummary = formatResetsIn(window, now, m);
  return (
    <CleanLimitRow
      label={window.label}
      value={`${left}%`}
      ariaValue={gt("{left}% left", { left })}
      tone={limitTone(left)}
      detail={resetSummary}
      tooltip={
        <>
          <span className="text-foreground">
            {gt("{label}: {left}% left", { label: window.label, left })}
          </span>
          {accountLabel ? <span className="text-muted-foreground">{accountLabel}</span> : null}
          {window.resetsAt && resetsAt > now ? (
            <span className="text-muted-foreground">
              {gt("Resets in {duration} · {time}", {
                duration: formatDuration(resetsAt - now, m),
                time: formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m),
              })}
            </span>
          ) : null}
        </>
      }
    />
  );
}

function PoolRow({ window, now }: { readonly window: LimitPoolWindow; readonly now: number }) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const left = window.remainingPercent;
  const accounts = window.members.length;
  const from = poolSources(window);
  const sourceLabels = [...from.hubs, ...(from.signedIn ? [gt("Signed-in accounts")] : [])];
  const next = nextPoolReset(window, now);
  const resetsAt = next?.member.window.resetsAt;
  const reset =
    next && resetsAt
      ? {
          duration: formatDuration(next.at - now, m),
          time: formatUpcomingTimestamp(resetsAt, timestampFormat, now, undefined, m),
        }
      : null;
  const detail = next ? formatResetsIn(next.member.window, now, m) : null;
  return (
    <CleanLimitRow
      label={window.label}
      value={`${left}%`}
      ariaValue={gt("{left}% left", { left })}
      tone={limitTone(left)}
      detail={detail}
      tooltip={
        <>
          <span className="text-foreground">
            {accounts > 1
              ? gt("{label}: {left}% left across {accounts} accounts", {
                  label: window.label,
                  left,
                  accounts,
                })
              : gt("{label}: {left}% left", { label: window.label, left })}
          </span>
          {next && reset ? (
            <span className="text-muted-foreground">
              {accounts > 1
                ? gt("+{percent}% in {duration} · {time}", {
                    percent: next.restoresPercent,
                    ...reset,
                  })
                : gt("Resets in {duration} · {time}", reset)}
            </span>
          ) : null}
          {sourceLabels.length > 0 ? (
            <span className="text-muted-foreground">
              {gt("From {sources}", { sources: sourceLabels.join(", ") })}
            </span>
          ) : null}
        </>
      }
    />
  );
}

function CleanLimitRow({
  label,
  value,
  ariaValue = value,
  tone,
  detail = null,
  mutedValue = false,
  tooltip,
}: {
  readonly label: string;
  readonly value: string;
  readonly ariaValue?: string;
  readonly tone: UsageTone;
  readonly detail?: string | null;
  readonly mutedValue?: boolean;
  readonly tooltip: ReactNode;
}) {
  const gt = useGT();
  const rowProps = {
    "aria-label": gt("{label}: {value}", { label, value: ariaValue }),
    className: cn(
      "group flex h-6 cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 outline-none hover:bg-black/[0.035] active:bg-black/[0.06] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:active:bg-white/[0.12] dark:data-popup-open:bg-white/[0.08]",
    ),
  };
  return (
    <Tooltip>
      <TooltipTrigger render={<Link to="/usage" {...rowProps} />}>
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="max-w-28 truncate text-muted-foreground group-hover:text-foreground">
            {label}
          </span>
          <span
            className={cn(
              "shrink-0 font-medium tabular-nums",
              tone === "error"
                ? "text-error-foreground"
                : tone === "warning"
                  ? "text-warning-foreground"
                  : mutedValue
                    ? "text-muted-foreground"
                    : "text-foreground/85",
            )}
          >
            {value}
          </span>
        </span>
        {detail ? (
          <span className="truncate text-end text-muted-foreground tabular-nums">{detail}</span>
        ) : null}
      </TooltipTrigger>
      {/* Rows sit 8px inside the card; clear its edge instead of overlapping it. */}
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5">
          {tooltip}
          <span className="text-muted-foreground">{gt("Open usage")}</span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

/** One label, hairline, and value row; the whole row opens the details tooltip. */
function UsageRow({
  label,
  fill,
  tone,
  tick = null,
  value,
  ariaValue = value,
  tooltip,
  muted = false,
}: {
  readonly label: string;
  /** Bar fill from 0 to 100. Null hides the bar. */
  readonly fill: number | null;
  readonly tone: UsageTone;
  /** A marker on the bar, from 0 to 100. */
  readonly tick?: number | null;
  readonly value: string;
  readonly ariaValue?: string;
  readonly tooltip: ReactNode;
  readonly muted?: boolean;
}) {
  const gt = useGT();
  const rowProps = {
    "aria-label": gt("{label}: {value}", { label, value: ariaValue }),
    className:
      "col-span-3 grid h-6 cursor-default grid-cols-subgrid items-center rounded-lg px-2.5 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]",
  };
  return (
    <Tooltip>
      <TooltipTrigger render={<div tabIndex={0} {...rowProps} />}>
        <span className="max-w-28 truncate text-muted-foreground">{label}</span>
        {fill !== null ? (
          <span
            data-usage-bar="true"
            className="relative h-[3px] rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20"
          >
            {fill > 0 ? (
              <span
                className={cn(
                  "absolute inset-y-0 left-0 rounded-full",
                  tone === "error"
                    ? "bg-error"
                    : tone === "warning"
                      ? "bg-warning"
                      : muted
                        ? "bg-muted-foreground"
                        : "bg-foreground/80",
                )}
                style={{ width: `max(${fill}%, 6px)` }}
              />
            ) : null}
            {tick !== null ? (
              <span
                aria-hidden
                data-pace-tick="true"
                className="absolute -top-[3px] h-[9px] w-px -translate-x-1/2 bg-foreground/75"
                style={{ left: `clamp(0.5px, ${tick}%, calc(100% - 0.5px))` }}
              />
            ) : null}
          </span>
        ) : null}
        <span
          className={cn(
            // Text-only rows span the bar column so they never widen the shared value column.
            "text-end font-medium tabular-nums",
            fill === null && "col-span-2",
            tone === "error"
              ? "text-error-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : fill === null
                  ? "text-muted-foreground"
                  : "text-foreground/80",
          )}
        >
          {value}
        </span>
      </TooltipTrigger>
      {/* Rows sit 8px inside the card; clear its edge instead of overlapping it. */}
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5">{tooltip}</div>
      </TooltipPopup>
    </Tooltip>
  );
}
