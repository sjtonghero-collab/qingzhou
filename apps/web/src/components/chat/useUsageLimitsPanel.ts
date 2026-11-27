import { msg, useMessages } from "gt-react";
import { m } from "~/i18n/messages";
import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  UsageLimitSourceSnapshots,
  UsageLimitsReport,
} from "@t3tools/contracts";
import {
  collectProviderUsageLimits,
  hasProviderUsageLimits,
  remainingPercent,
} from "@t3tools/shared/usageLimits";
import { useState } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useStableCallback } from "../../hooks/useStableCallback";
import { toastManager } from "../ui/toast";
import { usageLimitsBannerItem } from "./ComposerUsageLimits";

const FIVE_HOUR_WINDOW_MINS = 5 * 60;

export function resolveCompactFiveHourRemaining(
  report: UsageLimitsReport | null,
  providerInstanceId: ProviderInstanceId | null,
  now: number,
  providers?: readonly ServerProvider[],
): number | undefined {
  if (providerInstanceId === null) return undefined;
  const limits =
    report?.accounts.find((item) => item.instanceId === providerInstanceId)?.limits ??
    providers?.find((entry) => entry.instanceId === providerInstanceId)?.usageLimits;
  if (!limits || limits.unavailable) return undefined;
  const remainingPercents = limits.windows.flatMap((window) => {
    if (window.windowDurationMins !== FIVE_HOUR_WINDOW_MINS) return [];
    if (typeof window.usedPercent !== "number" || !Number.isFinite(window.usedPercent)) return [];
    if (window.resetsAt !== undefined) {
      const resetAt = Date.parse(window.resetsAt);
      if (!Number.isFinite(resetAt) || resetAt <= now) return [];
    }
    const percent = remainingPercent(window);
    return Number.isFinite(percent) ? [percent] : [];
  });
  return remainingPercents.length > 0 ? Math.min(...remainingPercents) : undefined;
}

/** Keep opened data live. Retain hidden panels during reconnect; clear when quota-spending work resumes. */
export function useUsageLimitsPanel(input: {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
  readonly panelKey: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providerDriver: ServerProvider["driver"] | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
}) {
  const {
    environmentId,
    threadKey,
    panelKey,
    providerInstanceId,
    model,
    providerDriver,
    providers,
    sources,
  } = input;
  const messages = useMessages();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const [panel, setPanel] = useState<{
    readonly key: string;
    readonly threadKey: string;
    readonly now: number;
  } | null>(null);
  if (panel !== null && panelKey !== null && panel.key !== panelKey) {
    setPanel(null);
  }
  const selectedReport =
    panelKey !== null && providerInstanceId !== null
      ? collectProviderUsageLimits(providerInstanceId, providers, sources, now, model)
      : null;
  const remaining =
    panelKey !== null && providerInstanceId !== null
      ? resolveCompactFiveHourRemaining(selectedReport, providerInstanceId, now, providers)
      : undefined;
  const report = panel !== null && panel.key === panelKey ? selectedReport : null;
  const banner =
    report !== null && panel !== null
      ? // A fresh id per opening: the stack keeps the last dismissed id as "exiting".
        usageLimitsBannerItem(
          `usage-limits:${panel.key}:${panel.now}`,
          report,
          environmentId,
          () => setPanel(null),
          messages,
        )
      : null;
  // Intercept /usage-limits only when Limits has selected-provider data.
  const offered =
    providerDriver !== null && hasProviderUsageLimits(providerDriver, providers, sources);

  const open = useStableCallback(() => {
    const openNow = Date.now();
    const nextReport =
      providerInstanceId !== null && panelKey !== null
        ? collectProviderUsageLimits(providerInstanceId, providers, sources, openNow, model)
        : null;
    if (nextReport && panelKey !== null) {
      setPanel({ key: panelKey, threadKey, now: openNow });
      return true;
    }
    setPanel(null);
    toastManager.add({
      type: "info",
      title: m(msg("Usage limits are unavailable for this provider")),
    });
    return false;
  });
  // Async responses may clear only their originating thread's panel.
  const clearFor = useStableCallback((originThreadKey: string) =>
    setPanel((current) =>
      current !== null && current.threadKey === originThreadKey ? null : current,
    ),
  );

  return { banner, offered, remaining, open, clearFor };
}
