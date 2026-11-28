import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { type LimitPoolWindow, remainingPercent } from "@t3tools/shared/usageLimits";
import { formatDuration, formatResetsIn, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { ChevronRightIcon, GaugeIcon, RefreshCwIcon } from "lucide-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentScope } from "../../state/session";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { providerClients } from "../settings/providerDriverMeta";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { UsageAccessDialog } from "../usage/UsageAccessDialog";
import {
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

export type UsageTone = "error" | "warning" | null;

const MAX_COLLAPSED_QUOTA_ROWS = 4;

function limitTone(left: number | null): UsageTone {
  if (left === null) return null;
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

function doNotSubscribeAntigravity() {
  return () => {};
}

function providerDisplayLabel(provider: ServerProvider): string {
  const custom = provider.displayName?.trim();
  if (custom) return custom;
  const driverLabel = providerClients.get(provider.driver)?.label;
  return driverLabel ?? String(provider.instanceId);
}

function pickSessionAndWeekly(windows: ReadonlyArray<ServerProviderUsageWindow>): {
  readonly session: ServerProviderUsageWindow | null;
  readonly weekly: ServerProviderUsageWindow | null;
} {
  let session: ServerProviderUsageWindow | null = null;
  let weekly: ServerProviderUsageWindow | null = null;
  for (const window of windows) {
    if (window.kind === "session" && session === null) {
      session = window;
    } else if ((window.kind === "weekly" || window.kind === "monthly") && weekly === null) {
      weekly = window;
    }
  }
  if (session === null && weekly === null && windows[0]) {
    session = windows[0];
  }
  return { session, weekly };
}

function pickPoolSessionAndWeekly(windows: ReadonlyArray<LimitPoolWindow>): {
  readonly session: LimitPoolWindow | null;
  readonly weekly: LimitPoolWindow | null;
} {
  let session: LimitPoolWindow | null = null;
  let weekly: LimitPoolWindow | null = null;
  for (const window of windows) {
    if (window.kind === "session" && session === null) {
      session = window;
    } else if ((window.kind === "weekly" || window.kind === "monthly") && weekly === null) {
      weekly = window;
    }
  }
  if (session === null && weekly === null && windows[0]) {
    session = windows[0];
  }
  return { session, weekly };
}

function AntigravityQuotaErrorText({ reason }: { readonly reason: string }) {
  const gt = useGT();
  const message =
    reason === "not_signed_in"
      ? gt("Sign in to this account first")
      : reason === "auth_expired"
        ? gt("Session expired; sign in again")
        : reason === "cli_not_found"
          ? gt("Official agy CLI not found")
          : reason === "timeout"
            ? gt("Quota check timed out")
            : gt("Could not read quota");
  return <span className="text-warning-foreground">{message}</span>;
}

function AntigravityQuotaTooltip({
  label,
  entry,
  errorReason,
  now,
}: {
  readonly label: string;
  readonly entry: AntigravityQuotaEntry | undefined;
  readonly errorReason: string | undefined;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const geminiPool = entry?.pools.find((pool) => pool.id === "gemini") ?? entry?.pools[0];
  const claudePool = entry?.pools.find((pool) => pool.id === "claude");
  const fiveHour = geminiPool?.buckets.find((bucket) => bucket.window === "5h");
  const weekly = geminiPool?.buckets.find((bucket) => bucket.window === "weekly");
  const claudeFiveHour = claudePool?.buckets.find((bucket) => bucket.window === "5h");
  const claudeWeekly = claudePool?.buckets.find((bucket) => bucket.window === "weekly");
  const queriedClock = entry ? formatQueriedClock(entry.queriedAt) : null;

  return (
    <div className="flex flex-col gap-0.5 text-xs">
      <span className="font-medium text-foreground">{label}</span>
      {fiveHour ? (
        <span className="text-muted-foreground">
          {gt("Gemini 5h: {left}% left", { left: fiveHour.remainingPercent })}
          {fiveHour.resetsAt && Date.parse(fiveHour.resetsAt) > now
            ? ` · ${formatDuration(Date.parse(fiveHour.resetsAt) - now, m)} · ${formatUpcomingTimestamp(fiveHour.resetsAt, timestampFormat, now, undefined, m)}`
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
      {!fiveHour && !weekly && !errorReason ? (
        <span className="text-muted-foreground">{gt("Click refresh to check quota")}</span>
      ) : null}
      {errorReason ? <AntigravityQuotaErrorText reason={errorReason} /> : null}
      {queriedClock ? (
        <span className="text-muted-foreground">
          {gt("Checked at {time}", { time: queriedClock })}
        </span>
      ) : null}
    </div>
  );
}

function PoolQuotaTooltip({
  label,
  windows,
  now,
}: {
  readonly label: string;
  readonly windows: ReadonlyArray<LimitPoolWindow>;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const primary = windows[0];
  const accounts = primary?.members.length ?? 0;
  const from = primary ? poolSources(primary) : { hubs: [], signedIn: false };
  const sourceLabels = [...from.hubs, ...(from.signedIn ? [gt("Signed-in accounts")] : [])];
  const next = primary ? nextPoolReset(primary, now) : null;
  const resetsAt = next?.member.window.resetsAt;
  const reset =
    next && resetsAt
      ? {
          duration: formatDuration(next.at - now, m),
          time: formatUpcomingTimestamp(resetsAt, timestampFormat, now, undefined, m),
        }
      : null;

  return (
    <div className="flex flex-col gap-0.5 text-xs">
      <span className="font-medium text-foreground">{label}</span>
      {windows.map((window) => {
        const memberCount = window.members.length;
        return (
          <span key={window.id} className="text-muted-foreground">
            {memberCount > 1
              ? gt("{label}: {left}% left across {accounts} accounts", {
                  label: window.label,
                  left: window.remainingPercent,
                  accounts: memberCount,
                })
              : gt("{label}: {left}% left", {
                  label: window.label,
                  left: window.remainingPercent,
                })}
          </span>
        );
      })}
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
      <span className="text-muted-foreground">{gt("Open usage")}</span>
    </div>
  );
}

function OfficialWindowsTooltip({
  label,
  windows,
  now,
}: {
  readonly label: string;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  return (
    <div className="flex flex-col gap-0.5 text-xs">
      <span className="font-medium text-foreground">{label}</span>
      {windows.map((window) => {
        const left = remainingPercent(window);
        const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
        return (
          <div key={window.id} className="flex flex-col">
            <span className="text-muted-foreground">
              {gt("{label}: {left}% left", { label: window.label, left })}
            </span>
            {window.resetsAt && resetsAt > now ? (
              <span className="text-muted-foreground">
                {gt("Resets in {duration} · {time}", {
                  duration: formatDuration(resetsAt - now, m),
                  time: formatUpcomingTimestamp(
                    window.resetsAt,
                    timestampFormat,
                    now,
                    undefined,
                    m,
                  ),
                })}
              </span>
            ) : null}
          </div>
        );
      })}
      <span className="text-muted-foreground">{gt("Open usage")}</span>
    </div>
  );
}

type CompactQuotaRowModel =
  | {
      readonly kind: "antigravity";
      readonly key: string;
      readonly label: string;
      readonly isCurrent: boolean;
      readonly fiveHourLeft: number | null;
      readonly fiveHourResetsAt: string | null;
      readonly weeklyLeft: number | null;
      readonly weeklyResetsAt: string | null;
      readonly instanceId: string;
      readonly entry: AntigravityQuotaEntry | undefined;
      readonly refreshing: boolean;
      readonly errorReason: string | undefined;
    }
  | {
      readonly kind: "pool";
      readonly key: string;
      readonly label: string;
      readonly isCurrent: boolean;
      readonly fiveHourLeft: number | null;
      readonly fiveHourResetsAt: string | null;
      readonly weeklyLeft: number | null;
      readonly weeklyResetsAt: string | null;
      readonly windows: ReadonlyArray<LimitPoolWindow>;
    }
  | {
      readonly kind: "official";
      readonly key: string;
      readonly label: string;
      readonly isCurrent: boolean;
      readonly fiveHourLeft: number | null;
      readonly fiveHourResetsAt: string | null;
      readonly weeklyLeft: number | null;
      readonly weeklyResetsAt: string | null;
      readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
    };

function CompactResetCountdown({
  resetsAt,
  now,
}: {
  readonly resetsAt: string | null;
  readonly now: number;
}) {
  const gt = useGT();
  if (!resetsAt) return null;
  const parsed = Date.parse(resetsAt);
  if (!Number.isFinite(parsed) || parsed <= now) return null;
  const remainingMs = parsed - now;
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  let label: string;
  if (days > 0) {
    label = gt("{days}d", { days });
  } else if (hours > 0 && minutes > 0) {
    label = `${hours}h${minutes}m`;
  } else if (hours > 0) {
    label = `${hours}h`;
  } else {
    label = `${minutes}m`;
  }
  return (
    <span className="font-mono text-3xs leading-tight font-normal text-muted-foreground tabular-nums">
      {label}
    </span>
  );
}

function CompactQuotaRow({
  row,
  now,
}: {
  readonly row: CompactQuotaRowModel;
  readonly now: number;
}) {
  const gt = useGT();
  const fiveHourTone = limitTone(row.fiveHourLeft);
  const weeklyTone = limitTone(row.weeklyLeft);
  const hasError = row.kind === "antigravity" && Boolean(row.errorReason);
  const queriedClock =
    row.kind === "antigravity" && row.entry ? formatQueriedClock(row.entry.queriedAt) : null;
  const accountSubLabel =
    row.kind === "antigravity"
      ? row.refreshing
        ? gt("Checking…")
        : queriedClock
          ? gt("Checked {time}", { time: queriedClock })
          : gt("Not checked")
      : gt("Auto");

  const rowInner = (
    <>
      <span className="flex min-w-0 items-start gap-1.5">
        <span
          aria-hidden="true"
          className={cn(
            "mt-1 size-1.5 shrink-0 rounded-full",
            hasError ? "bg-warning" : row.isCurrent ? "bg-info" : "bg-muted-foreground/45",
          )}
        />
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="truncate text-xs font-medium text-foreground/90">{row.label}</span>
          <span className="truncate font-mono text-3xs text-muted-foreground tabular-nums">
            {accountSubLabel}
          </span>
        </span>
      </span>
      <span className="flex flex-col items-end leading-tight">
        <span
          className={cn(
            "font-mono text-xs font-semibold tabular-nums",
            fiveHourTone === "error"
              ? "text-error-foreground"
              : fiveHourTone === "warning"
                ? "text-warning-foreground"
                : row.fiveHourLeft === null
                  ? "text-muted-foreground"
                  : "text-foreground/90",
          )}
        >
          {row.fiveHourLeft !== null ? `${row.fiveHourLeft}%` : "-"}
        </span>
        <CompactResetCountdown resetsAt={row.fiveHourResetsAt} now={now} />
      </span>
      <span className="flex flex-col items-end leading-tight">
        <span
          className={cn(
            "font-mono text-xs tabular-nums",
            weeklyTone === "error"
              ? "text-error-foreground"
              : weeklyTone === "warning"
                ? "text-warning-foreground"
                : "text-muted-foreground",
          )}
        >
          {row.weeklyLeft !== null ? `${row.weeklyLeft}%` : "-"}
        </span>
        <CompactResetCountdown resetsAt={row.weeklyResetsAt} now={now} />
      </span>
    </>
  );

  return (
    <div
      data-compact-quota-row={row.key}
      className={cn(
        "grid min-h-9 grid-cols-[minmax(0,1fr)_3.25rem_2.75rem_1.25rem] items-center gap-1 rounded-md px-1.5 py-1 transition-colors",
        row.isCurrent ? "bg-info/10" : "hover:bg-muted/45",
      )}
    >
      {row.kind === "antigravity" ? (
        <>
          <Tooltip>
            <TooltipTrigger
              render={
                <div
                  tabIndex={0}
                  className="col-span-3 grid cursor-default grid-cols-subgrid items-center rounded outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
            >
              {rowInner}
            </TooltipTrigger>
            <TooltipPopup side="left" sideOffset={16}>
              <AntigravityQuotaTooltip
                label={row.label}
                entry={row.entry}
                errorReason={row.errorReason}
                now={now}
              />
            </TooltipPopup>
          </Tooltip>
          <SharedTooltipTrigger
            label={
              row.refreshing
                ? gt("Checking {account} quota…", { account: row.label })
                : gt("Refresh {account} quota", { account: row.label })
            }
            side="left"
            render={
              <button
                type="button"
                disabled={row.refreshing}
                aria-label={gt("Refresh {account} quota", { account: row.label })}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
                onClick={() => {
                  void refreshAntigravityAccountQuota(row.instanceId);
                }}
              />
            }
          >
            <RefreshCwIcon
              aria-hidden="true"
              className={cn("size-3", row.refreshing && "animate-spin text-info")}
            />
          </SharedTooltipTrigger>
        </>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Link
                to="/usage"
                className="col-span-4 grid cursor-pointer grid-cols-subgrid items-center rounded outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            {rowInner}
            <span className="inline-flex justify-center text-muted-foreground/70">
              <ChevronRightIcon aria-hidden="true" className="size-3" />
            </span>
          </TooltipTrigger>
          <TooltipPopup side="left" sideOffset={16}>
            {row.kind === "pool" ? (
              <PoolQuotaTooltip label={row.label} windows={row.windows} now={now} />
            ) : (
              <OfficialWindowsTooltip label={row.label} windows={row.windows} now={now} />
            )}
          </TooltipPopup>
        </Tooltip>
      )}
    </div>
  );
}

/** Compact multi-provider single-row quota table with independent Antigravity account refresh. */
export function ThreadDetailsUsage({
  environmentId,
  providerInstanceId,
  model,
  providers,
  sources,
}: Omit<ThreadDetailsUsageInput, "contextWindow"> & {
  readonly environmentId?: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const [showAllRows, setShowAllRows] = useState(false);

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

  const antigravityRows: CompactQuotaRowModel[] = antigravityProviders.map((provider) => {
    const id = String(provider.instanceId);
    const entry = antigravitySnapshot.entries[id];
    const geminiPool = entry?.pools.find((pool) => pool.id === "gemini") ?? entry?.pools[0];
    const fiveHour = geminiPool?.buckets.find((bucket) => bucket.window === "5h");
    const weekly = geminiPool?.buckets.find((bucket) => bucket.window === "weekly");
    return {
      kind: "antigravity",
      key: `agy:${id}`,
      label: providerDisplayLabel(provider),
      isCurrent: provider.instanceId === providerInstanceId,
      fiveHourLeft: fiveHour ? fiveHour.remainingPercent : null,
      fiveHourResetsAt: fiveHour?.resetsAt ?? null,
      weeklyLeft: weekly ? weekly.remainingPercent : null,
      weeklyResetsAt: weekly?.resetsAt ?? null,
      instanceId: id,
      entry,
      refreshing: antigravitySnapshot.refreshingIds.has(id),
      errorReason: antigravitySnapshot.errorsByInstance[id],
    };
  });

  const officialRows: CompactQuotaRowModel[] = [];
  for (const provider of providers) {
    if (!provider.enabled || provider.driver === "antigravity") continue;
    const isCurrent = provider.instanceId === providerInstanceId;
    const resolved = resolveThreadDetailsLimits(
      provider.instanceId,
      isCurrent ? model : null,
      providers,
      sources,
      now,
    );
    const httpQuotas = resolveThreadHttpQuotas(provider.instanceId, sources);
    const label = providerDisplayLabel(provider);

    if (resolved?.kind === "pool") {
      const { session, weekly } = pickPoolSessionAndWeekly(resolved.windows);
      officialRows.push({
        kind: "pool",
        key: `pool:${String(provider.instanceId)}`,
        label,
        isCurrent,
        fiveHourLeft: session ? session.remainingPercent : null,
        fiveHourResetsAt: session
          ? (nextPoolReset(session, now)?.member.window.resetsAt ?? null)
          : null,
        weeklyLeft: weekly ? weekly.remainingPercent : null,
        weeklyResetsAt: weekly
          ? (nextPoolReset(weekly, now)?.member.window.resetsAt ?? null)
          : null,
        windows: resolved.windows,
      });
      continue;
    }

    const usableInstanceLimits =
      resolved?.kind === "instance" && limitsNotice(resolved.limits) === null
        ? resolved.limits
        : null;
    const windows = usableInstanceLimits
      ? usableInstanceLimits.windows
      : httpQuotas.map((entry) => entry.window);
    if (windows.length === 0) continue;

    const { session, weekly } = pickSessionAndWeekly(windows);
    officialRows.push({
      kind: "official",
      key: `official:${String(provider.instanceId)}`,
      label,
      isCurrent,
      fiveHourLeft: session ? remainingPercent(session) : null,
      fiveHourResetsAt: session?.resetsAt ?? null,
      weeklyLeft: weekly ? remainingPercent(weekly) : null,
      weeklyResetsAt: weekly?.resetsAt ?? null,
      windows,
    });
  }

  const activeResolved = resolveThreadDetailsLimits(
    providerInstanceId,
    model,
    providers,
    sources,
    now,
  );

  const allRows = [...antigravityRows, ...officialRows].sort(
    (a, b) => Number(b.isCurrent) - Number(a.isCurrent),
  );

  if (allRows.length === 0) {
    if (activeResolved?.kind === "instance") {
      return (
        <ThreadDetailsSection
          headingId="thread-details-usage-heading"
          title={gt("Usage limits")}
          showHeading={false}
        >
          {activeResolved.limits.needsUsageAccess &&
          environmentId !== undefined &&
          providerInstanceId !== null ? (
            <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
              <UsageAccessRow
                environmentId={environmentId}
                instanceId={providerInstanceId}
                providers={providers}
              />
            </div>
          ) : (
            <div className="flex flex-col text-xs">
              <InstanceFallbackRows limits={activeResolved.limits} now={now} />
            </div>
          )}
        </ThreadDetailsSection>
      );
    }
    return null;
  }

  const visibleRows = showAllRows ? allRows : allRows.slice(0, MAX_COLLAPSED_QUOTA_ROWS);
  const hiddenCount = allRows.length - visibleRows.length;

  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title={gt("Usage limits")}
      icon={<GaugeIcon className="size-3" />}
      actions={
        <Link
          to="/usage"
          className="text-2xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <T>Usage</T>
        </Link>
      }
    >
      <div className="flex flex-col px-0.5 text-xs">
        <div className="grid grid-cols-[minmax(0,1fr)_3.25rem_2.75rem_1.25rem] items-center gap-1 px-1.5 pb-1 text-3xs font-medium text-muted-foreground/75 select-none">
          <span>
            <T>Account</T>
          </span>
          <span className="text-end">
            <T>5h</T>
          </span>
          <span className="text-end">
            <T>Wk</T>
          </span>
          <span />
        </div>
        <div className="divide-y divide-dashed divide-border/55">
          {visibleRows.map((row) => (
            <CompactQuotaRow key={row.key} row={row} now={now} />
          ))}
        </div>
        {hiddenCount > 0 || (showAllRows && allRows.length > MAX_COLLAPSED_QUOTA_ROWS) ? (
          <button
            type="button"
            className="mt-0.5 w-full cursor-pointer rounded px-1.5 py-0.5 text-left text-3xs text-muted-foreground outline-none hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => setShowAllRows((current) => !current)}
          >
            {showAllRows ? (
              <T>Show fewer</T>
            ) : (
              <T>
                Show <Var>{hiddenCount}</Var> more
              </T>
            )}
          </button>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

function InstanceFallbackRows({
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
  return limits.windows.map((window) => {
    const left = remainingPercent(window);
    return (
      <CleanLimitRow
        key={window.id}
        label={window.label}
        value={`${left}%`}
        ariaValue={gt("{left}% left", { left })}
        tone={limitTone(left)}
        detail={formatResetsIn(window, now, m)}
        tooltip={
          <span className="text-foreground">
            {gt("{label}: {left}% left", { label: window.label, left })}
          </span>
        }
      />
    );
  });
}

/** Limits that need T3 to read the agent's sign-in, which the user has not allowed yet. */
function UsageAccessRow({
  environmentId,
  instanceId,
  providers,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly providers: readonly ServerProvider[];
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const canAnswer = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const provider = providers.find((entry) => entry.instanceId === instanceId);
  if (provider === undefined) return null;
  return (
    <>
      <div className="col-span-3 grid h-6 grid-cols-subgrid items-center px-2.5">
        <span className="text-muted-foreground">
          {gt("Limits", { $context: "usage limits row label" })}
        </span>
        <span className="col-span-2 text-end">
          {canAnswer ? (
            <Button size="micro" variant="outline" onClick={() => setOpen(true)}>
              {gt("Set up", { $context: "allow reading an agent's usage limits" })}
            </Button>
          ) : (
            <span className="text-muted-foreground">{gt("Unavailable")}</span>
          )}
        </span>
      </div>
      {open ? (
        <UsageAccessDialog
          prompts={[
            {
              environmentId,
              environmentLabel: "",
              instanceId,
              driver: provider.driver,
            },
          ]}
          onOpenChange={setOpen}
        />
      ) : null}
    </>
  );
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
export function UsageRow({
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
  readonly fill: number | null;
  readonly tone: UsageTone;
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
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5">{tooltip}</div>
      </TooltipPopup>
    </Tooltip>
  );
}
