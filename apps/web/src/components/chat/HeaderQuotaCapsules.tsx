import type {
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { type LimitPoolWindow, remainingPercent } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { T, useGT, useLocale } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { providerClients } from "../settings/providerDriverMeta";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  type AntigravityQuotaEntry,
  type AntigravityQuotaPool,
  getAntigravityQuotaSnapshot,
  getEmptyAntigravityQuotaSnapshot,
  refreshAntigravityAccountQuota,
  subscribeAntigravityQuota,
} from "./antigravityQuotaStore";
import {
  nextPoolReset,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

export interface HeaderQuotaCapsulesProps {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
}

type QuotaTone = "error" | "warning" | "ok" | "muted";

interface QuotaWindowBar {
  readonly id: string;
  readonly kind: "5h" | "weekly";
  readonly label?: string | undefined;
  readonly remainingPercent: number;
  readonly resetsAt: string | null;
}

interface QuotaPoolDisplay {
  readonly id: string;
  readonly label: string;
  readonly windows: ReadonlyArray<QuotaWindowBar>;
}

interface HeaderQuotaAccount {
  readonly kind: "antigravity" | "official";
  readonly key: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly isCurrent: boolean;
  /** 5-hour remaining % used for the top-bar capsule ring (falls back to weekly if 5h is omitted). */
  readonly capsulePercent: number | null;
  readonly instanceId: string;
  readonly checkedAt: string | null;
  readonly refreshing: boolean;
  readonly errorReason: string | undefined;
  readonly pools: ReadonlyArray<QuotaPoolDisplay>;
}

const POOL_SORT_ORDER: Readonly<Record<string, number>> = {
  gemini: 0,
  claude: 1,
};

function doNotSubscribeAntigravity() {
  return () => {};
}

function quotaTone(left: number | null): QuotaTone {
  if (left === null) return "muted";
  if (left <= 10) return "error";
  if (left <= 20) return "warning";
  return "ok";
}

function providerDisplayLabel(provider: ServerProvider): string {
  const custom = provider.displayName?.trim();
  if (custom) return custom;
  const driverLabel = providerClients.get(provider.driver)?.label;
  return driverLabel ?? String(provider.instanceId);
}

/** Shortens long display names like "Antigravity大号" -> "大号", "Claude Code" -> "Claude", or "magpie · Codex" -> "Codex" for the top bar. */
export function compactCapsuleLabel(label: string): string {
  const trimmed = label.trim();
  const agyMatch = /^antigravity[\s·_-]*(.+)$/i.exec(trimmed);
  if (agyMatch?.[1]?.trim()) {
    return agyMatch[1].trim();
  }
  const normalized = trimmed.includes("·")
    ? (trimmed
        .split("·")
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
        .at(-1) ?? trimmed)
    : trimmed;
  if (/^claude(?:\s+(?:code|agent))$/i.test(normalized)) {
    return "Claude";
  }
  return normalized;
}

function formatClockHHMM(iso: string): string | null {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function calendarDayIndex(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

const ZH_WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** Formats a reset ISO timestamp as "今天 03:39", "明天 06:00", or "周四 15:15" (localized). */
function formatResetSchedule(
  resetsAt: string | null,
  nowMs: number,
  locale: string,
  remainingPercentValue: number,
  fullLabel: string,
  todayLabel: string,
  tomorrowLabel: string,
): string {
  if (!resetsAt) {
    return remainingPercentValue >= 100 ? fullLabel : "";
  }
  const parsed = Date.parse(resetsAt);
  if (!Number.isFinite(parsed) || parsed <= nowMs) {
    return remainingPercentValue >= 100 ? fullLabel : "";
  }
  const target = new Date(parsed);
  const nowDate = new Date(nowMs);
  const hh = String(target.getHours()).padStart(2, "0");
  const mm = String(target.getMinutes()).padStart(2, "0");
  const clock = `${hh}:${mm}`;
  const diffDays = Math.round(calendarDayIndex(target) - calendarDayIndex(nowDate));

  if (diffDays <= 0) {
    return `${todayLabel} ${clock}`;
  }
  if (diffDays === 1) {
    return `${tomorrowLabel} ${clock}`;
  }
  if (diffDays < 7) {
    const isZh = locale.toLowerCase().startsWith("zh");
    const weekday = isZh
      ? (ZH_WEEKDAYS[target.getDay()] ?? "")
      : (EN_WEEKDAYS[target.getDay()] ?? "");
    return `${weekday} ${clock}`;
  }
  return `${target.getMonth() + 1}/${target.getDate()} ${clock}`;
}

function sortAntigravityPools(
  pools: ReadonlyArray<AntigravityQuotaPool>,
): ReadonlyArray<AntigravityQuotaPool> {
  return [...pools].sort((a, b) => (POOL_SORT_ORDER[a.id] ?? 9) - (POOL_SORT_ORDER[b.id] ?? 9));
}

function resolveAntigravityCapsulePercent(
  entry: AntigravityQuotaEntry | undefined,
  activeModel: string | null,
): number | null {
  if (!entry || entry.pools.length === 0) return null;
  const preferClaude = (activeModel ?? "").toLowerCase().includes("claude");
  const preferredPool =
    entry.pools.find((pool) => pool.id === (preferClaude ? "claude" : "gemini")) ??
    entry.pools.find((pool) => pool.id === "gemini") ??
    entry.pools[0];
  if (!preferredPool) return null;
  const fiveHour = preferredPool.buckets.find((bucket) => bucket.window === "5h");
  if (fiveHour) return fiveHour.remainingPercent;
  const weekly = preferredPool.buckets.find((bucket) => bucket.window === "weekly");
  return weekly ? weekly.remainingPercent : null;
}

function isModelScopedWeeklyWindow(window: Pick<ServerProviderUsageWindow, "id">): boolean {
  return window.id.startsWith("seven_day_");
}

function pickOfficialWindows(windows: ReadonlyArray<ServerProviderUsageWindow>): QuotaWindowBar[] {
  let session: ServerProviderUsageWindow | null = null;
  let primaryWeekly: ServerProviderUsageWindow | null = null;
  let fallbackWeekly: ServerProviderUsageWindow | null = null;
  const scopedWeeklies: ServerProviderUsageWindow[] = [];

  for (const window of windows) {
    if (window.kind === "session" && session === null) {
      session = window;
    } else if (window.kind === "weekly") {
      if (isModelScopedWeeklyWindow(window)) {
        scopedWeeklies.push(window);
      } else if (primaryWeekly === null) {
        primaryWeekly = window;
      }
    } else if (window.kind === "monthly" && fallbackWeekly === null) {
      fallbackWeekly = window;
    }
  }

  const weekly = primaryWeekly ?? scopedWeeklies[0] ?? fallbackWeekly;
  if (session === null && weekly === null && windows[0]) {
    session = windows[0];
  }

  const bars: QuotaWindowBar[] = [];
  if (session) {
    bars.push({
      id: session.id,
      kind: "5h",
      remainingPercent: remainingPercent(session),
      resetsAt: session.resetsAt ?? null,
    });
  }
  if (weekly) {
    bars.push({
      id: weekly.id,
      kind: "weekly",
      remainingPercent: remainingPercent(weekly),
      resetsAt: weekly.resetsAt ?? null,
    });
  }
  for (const scoped of scopedWeeklies) {
    if (scoped.id === weekly?.id) continue;
    const shortScope = scoped.label.replace(/^Weekly\s*·\s*/i, "").trim();
    bars.push({
      id: scoped.id,
      kind: "weekly",
      ...(shortScope ? { label: shortScope } : {}),
      remainingPercent: remainingPercent(scoped),
      resetsAt: scoped.resetsAt ?? null,
    });
  }
  return bars;
}

function pickPoolWindows(windows: ReadonlyArray<LimitPoolWindow>, now: number): QuotaWindowBar[] {
  let session: LimitPoolWindow | null = null;
  let primaryWeekly: LimitPoolWindow | null = null;
  let fallbackWeekly: LimitPoolWindow | null = null;
  for (const window of windows) {
    if (window.kind === "session" && session === null) {
      session = window;
    } else if (window.kind === "weekly") {
      if (!isModelScopedWeeklyWindow(window) && primaryWeekly === null) {
        primaryWeekly = window;
      } else if (fallbackWeekly === null) {
        fallbackWeekly = window;
      }
    } else if (window.kind === "monthly" && fallbackWeekly === null) {
      fallbackWeekly = window;
    }
  }
  const weekly = primaryWeekly ?? fallbackWeekly;
  if (session === null && weekly === null && windows[0]) {
    session = windows[0];
  }
  const bars: QuotaWindowBar[] = [];
  if (session) {
    bars.push({
      id: session.id,
      kind: "5h",
      remainingPercent: session.remainingPercent,
      resetsAt: nextPoolReset(session, now)?.member.window.resetsAt ?? null,
    });
  }
  if (weekly) {
    bars.push({
      id: weekly.id,
      kind: "weekly",
      remainingPercent: weekly.remainingPercent,
      resetsAt: nextPoolReset(weekly, now)?.member.window.resetsAt ?? null,
    });
  }
  return bars;
}

function QuotaMiniRing({
  percent,
  size = 13,
}: {
  readonly percent: number | null;
  readonly size?: number;
}) {
  const tone = quotaTone(percent);
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const radius = 5.2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clamped / 100);
  const strokeClass =
    tone === "error"
      ? "text-destructive"
      : tone === "warning"
        ? "text-warning"
        : tone === "ok"
          ? "text-success"
          : "text-muted-foreground/50";

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 14 14"
      className="shrink-0 -rotate-90"
    >
      <circle
        cx="7"
        cy="7"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        className="text-foreground/15"
      />
      {percent !== null && clamped > 0 ? (
        <circle
          cx="7"
          cy="7"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className={cn("transition-[stroke-dashoffset] duration-200", strokeClass)}
        />
      ) : null}
    </svg>
  );
}

function QuotaBarRow({
  bar,
  now,
  locale,
}: {
  readonly bar: QuotaWindowBar;
  readonly now: number;
  readonly locale: string;
}) {
  const gt = useGT();
  const tone = quotaTone(bar.remainingPercent);
  const clamped = Math.max(0, Math.min(100, bar.remainingPercent));
  const resetText = formatResetSchedule(
    bar.resetsAt,
    now,
    locale,
    bar.remainingPercent,
    gt("Full"),
    gt("Today"),
    gt("Tomorrow"),
  );

  return (
    <div className="grid grid-cols-[2.5rem_minmax(0,1fr)_2.25rem_3.75rem] items-center gap-1.5">
      <span className="truncate text-2xs text-muted-foreground">
        {bar.label ?? (bar.kind === "5h" ? gt("5h window") : gt("Weekly window"))}
      </span>
      <span className="h-1.5 overflow-hidden rounded-full bg-foreground/12">
        <span
          className={cn(
            "block h-full rounded-full transition-[width] duration-200",
            tone === "error" ? "bg-destructive" : tone === "warning" ? "bg-warning" : "bg-success",
          )}
          style={{ width: clamped === 0 ? "3px" : `max(${clamped}%, 4px)` }}
        />
      </span>
      <span
        className={cn(
          "text-right font-mono text-2xs font-semibold tabular-nums",
          tone === "error"
            ? "text-error-foreground"
            : tone === "warning"
              ? "text-warning-foreground"
              : "text-foreground/90",
        )}
      >
        {bar.remainingPercent}%
      </span>
      <span className="truncate text-right font-mono text-3xs text-muted-foreground tabular-nums">
        {resetText}
      </span>
    </div>
  );
}

function AntigravityRefreshError({ reason }: { readonly reason: string }) {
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
  return <p className="text-2xs text-warning-foreground">{message}</p>;
}

/**
 * Top-bar circular 5-hour quota capsules that open a Stardust-style "Quota & resets" popover
 * with Gemini + Claude pool bars for Antigravity accounts (strictly independent per-account refresh)
 * alongside official providers like Codex.
 */
export function HeaderQuotaCapsules({
  providerInstanceId,
  model,
  providers,
  sources,
}: HeaderQuotaCapsulesProps) {
  const gt = useGT();
  const locale = useLocale();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const [open, setOpen] = useState(false);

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

  const antigravityAccounts: HeaderQuotaAccount[] = antigravityProviders.map((provider) => {
    const id = String(provider.instanceId);
    const label = providerDisplayLabel(provider);
    const entry = antigravitySnapshot.entries[id];
    const pools: QuotaPoolDisplay[] = entry
      ? sortAntigravityPools(entry.pools).map((pool) => ({
          id: pool.id,
          label:
            pool.id === "gemini"
              ? gt("Gemini")
              : pool.id === "claude"
                ? gt("Claude")
                : pool.name.trim() || pool.id,
          windows: pool.buckets
            .filter((bucket) => bucket.window === "5h" || bucket.window === "weekly")
            .map((bucket) => ({
              id: `${pool.id}:${bucket.window}`,
              kind: bucket.window === "weekly" ? "weekly" : "5h",
              remainingPercent: bucket.remainingPercent,
              resetsAt: bucket.resetsAt,
            })),
        }))
      : [];

    return {
      kind: "antigravity",
      key: `agy:${id}`,
      label,
      shortLabel: compactCapsuleLabel(label),
      isCurrent: provider.instanceId === providerInstanceId,
      capsulePercent: resolveAntigravityCapsulePercent(entry, model),
      instanceId: id,
      checkedAt: entry?.queriedAt ?? null,
      refreshing: antigravitySnapshot.refreshingIds.has(id),
      errorReason: antigravitySnapshot.errorsByInstance[id],
      pools,
    };
  });

  const officialAccounts: HeaderQuotaAccount[] = [];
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

    let windows: QuotaWindowBar[] = [];
    let checkedAt: string | null = null;
    if (resolved?.kind === "pool") {
      windows = pickPoolWindows(resolved.windows, now);
    } else {
      const usableLimits =
        resolved?.kind === "instance" && limitsNotice(resolved.limits) === null
          ? resolved.limits
          : null;
      checkedAt = usableLimits?.checkedAt ?? null;
      const rawWindows = usableLimits
        ? usableLimits.windows
        : httpQuotas.map((entry) => entry.window);
      windows = pickOfficialWindows(rawWindows);
    }
    if (windows.length === 0) continue;

    const fiveHour = windows.find((window) => window.kind === "5h") ?? windows[0];
    officialAccounts.push({
      kind: "official",
      key: `official:${String(provider.instanceId)}`,
      label,
      shortLabel: compactCapsuleLabel(label),
      isCurrent,
      capsulePercent: fiveHour ? fiveHour.remainingPercent : null,
      instanceId: String(provider.instanceId),
      checkedAt,
      refreshing: false,
      errorReason: undefined,
      pools: [{ id: "default", label, windows }],
    });
  }

  const accounts = [...antigravityAccounts, ...officialAccounts].sort(
    (a, b) => Number(b.isCurrent) - Number(a.isCurrent),
  );

  if (accounts.length === 0) {
    return null;
  }

  return (
    <div data-header-quota-capsules="true" className="shrink-0 [-webkit-app-region:no-drag]">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          openOnHover
          delay={120}
          closeDelay={180}
          aria-label={gt("Quota and resets")}
          render={
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-0.5 rounded-full border border-border/75 bg-card/85 p-0.5 text-2xs transition-colors outline-none hover:border-border focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          {accounts.map((account) => (
            <span
              key={account.key}
              data-quota-capsule={account.key}
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 leading-none transition-colors",
                account.isCurrent
                  ? "bg-secondary text-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <QuotaMiniRing percent={account.capsulePercent} size={12} />
              <span className="max-w-18 truncate">{account.shortLabel}</span>
              {account.capsulePercent !== null ? (
                <span className="font-mono text-3xs tabular-nums opacity-80">
                  {account.capsulePercent}%
                </span>
              ) : null}
            </span>
          ))}
        </PopoverTrigger>
        <PopoverPopup side="bottom" align="end" sideOffset={6} padding="none" width="md">
          <div className="flex flex-col gap-2.5 p-3">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-xs font-semibold text-foreground">
                <T>Quota &amp; resets</T>
              </span>
              <span className="text-3xs text-muted-foreground">
                <T>Per-account refresh</T>
              </span>
            </div>

            <div className="flex max-h-[65vh] flex-col gap-2 overflow-y-auto">
              {accounts.map((account) => {
                const checkedClock = account.checkedAt ? formatClockHHMM(account.checkedAt) : null;
                return (
                  <div
                    key={account.key}
                    data-quota-popover-account={account.key}
                    className={cn(
                      "flex flex-col gap-2 rounded-lg border px-2.5 py-2",
                      account.isCurrent
                        ? "border-info/35 bg-info/8"
                        : "border-border/70 bg-secondary/45",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <QuotaMiniRing percent={account.capsulePercent} size={13} />
                        <span className="truncate text-xs font-semibold text-foreground">
                          {account.label}
                        </span>
                        <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                          {account.kind === "antigravity"
                            ? account.refreshing
                              ? gt("Checking…")
                              : checkedClock
                                ? checkedClock
                                : gt("Not checked")
                            : gt("Auto")}
                        </span>
                      </div>
                      {account.kind === "antigravity" ? (
                        <SharedTooltipTrigger
                          label={
                            account.refreshing
                              ? gt("Checking {account} quota…", { account: account.label })
                              : gt("Refresh {account} quota", { account: account.label })
                          }
                          side="left"
                          render={
                            <button
                              type="button"
                              disabled={account.refreshing}
                              aria-label={gt("Refresh {account} quota", {
                                account: account.label,
                              })}
                              className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border/70 bg-background/80 text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
                              onClick={() => {
                                void refreshAntigravityAccountQuota(account.instanceId);
                              }}
                            />
                          }
                        >
                          <RefreshCwIcon
                            aria-hidden="true"
                            className={cn("size-3", account.refreshing && "animate-spin text-info")}
                          />
                        </SharedTooltipTrigger>
                      ) : null}
                    </div>

                    {account.errorReason ? (
                      <AntigravityRefreshError reason={account.errorReason} />
                    ) : null}

                    {account.kind === "antigravity" ? (
                      account.pools.length > 0 ? (
                        <div className="flex flex-col divide-y divide-dashed divide-border/65">
                          {account.pools.map((pool) => (
                            <div
                              key={pool.id}
                              data-quota-pool={`${account.key}:${pool.id}`}
                              className="flex flex-col gap-1 py-1.5 first:pt-0 last:pb-0"
                            >
                              <span
                                className={cn(
                                  "text-2xs font-semibold",
                                  pool.id === "claude" ? "text-info" : "text-foreground/85",
                                )}
                              >
                                {pool.label}
                              </span>
                              {pool.windows.map((bar) => (
                                <QuotaBarRow key={bar.id} bar={bar} now={now} locale={locale} />
                              ))}
                            </div>
                          ))}
                        </div>
                      ) : !account.errorReason ? (
                        <p className="text-2xs text-muted-foreground">
                          <T>Click refresh to check quota</T>
                        </p>
                      ) : null
                    ) : (
                      <div className="flex flex-col gap-1">
                        {account.pools[0]?.windows.map((bar) => (
                          <QuotaBarRow key={bar.id} bar={bar} now={now} locale={locale} />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-2 text-3xs text-muted-foreground">
              <span>
                <T>Cached locally · no background polling</T>
              </span>
              <Link
                to="/usage"
                onClick={() => setOpen(false)}
                className="rounded-full bg-warning/15 px-2.5 py-0.5 font-medium text-warning-foreground transition-colors hover:bg-warning/25"
              >
                <T>Full usage &amp; cost</T>
              </Link>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
