import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type UsageLimitsReport,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveCompactFiveHourRemaining } from "./useUsageLimitsPanel";

const now = Date.parse("2026-11-28T10:00:00.000Z");
const checkedAt = "2026-11-28T09:59:00.000Z";
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const claudeInstanceId = ProviderInstanceId.make("claudeAgent");

function makeReport(
  windows: readonly ServerProviderUsageWindow[],
  unavailable?: { readonly reason: "unsupported" | "probeFailed"; readonly message?: string },
): UsageLimitsReport {
  return {
    createdAt: "2026-11-28T10:00:00.000Z",
    accounts: [
      {
        id: claudeInstanceId,
        driver: claudeDriver,
        label: "Claude",
        instanceId: claudeInstanceId,
        limits: {
          checkedAt,
          windows: [...windows],
          ...(unavailable ? { unavailable } : {}),
        },
      },
    ],
    notices: [],
  };
}

describe("resolveCompactFiveHourRemaining", () => {
  it("returns rounded remaining percentage for an active 5-hour window", () => {
    const report = makeReport([
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: 36,
        windowDurationMins: 300,
        resetsAt: "2026-11-28T13:30:00.000Z",
      },
      {
        id: "seven_day",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 18,
        windowDurationMins: 10_080,
        resetsAt: "2026-12-04T10:00:00.000Z",
      },
    ]);

    expect(resolveCompactFiveHourRemaining(report, claudeInstanceId, now)).toBe(64);
  });

  it("returns undefined (never NaN or 0) when provider reports unavailable or no 5h window", () => {
    // Magpie / custom endpoint unsupported
    expect(
      resolveCompactFiveHourRemaining(
        makeReport([], { reason: "unsupported" }),
        claudeInstanceId,
        now,
      ),
    ).toBeUndefined();

    // Probe failed even if stale windows exist
    expect(
      resolveCompactFiveHourRemaining(
        makeReport(
          [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 50,
              windowDurationMins: 300,
              resetsAt: "2026-11-28T13:00:00.000Z",
            },
          ],
          { reason: "probeFailed" },
        ),
        claudeInstanceId,
        now,
      ),
    ).toBeUndefined();

    // Only weekly window reported (no 5h window)
    expect(
      resolveCompactFiveHourRemaining(
        makeReport([
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 25,
            windowDurationMins: 10_080,
            resetsAt: "2026-12-04T10:00:00.000Z",
          },
        ]),
        claudeInstanceId,
        now,
      ),
    ).toBeUndefined();

    // Antigravity / null report
    expect(resolveCompactFiveHourRemaining(null, claudeInstanceId, now)).toBeUndefined();
  });

  it("ignores expired 5h windows and non-finite usedPercent values", () => {
    const expiredReport = makeReport([
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: 40,
        windowDurationMins: 300,
        resetsAt: "2026-11-28T09:00:00.000Z",
      },
    ]);
    expect(resolveCompactFiveHourRemaining(expiredReport, claudeInstanceId, now)).toBeUndefined();

    const nanReport = makeReport([
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: Number.NaN,
        windowDurationMins: 300,
        resetsAt: "2026-11-28T13:00:00.000Z",
      },
    ]);
    expect(resolveCompactFiveHourRemaining(nanReport, claudeInstanceId, now)).toBeUndefined();
  });

  it("returns the lowest remaining percentage when multiple active 5h windows exist", () => {
    const report = makeReport([
      {
        id: "five_hour_a",
        kind: "session",
        label: "Session A",
        usedPercent: 20,
        windowDurationMins: 300,
        resetsAt: "2026-11-28T12:00:00.000Z",
      },
      {
        id: "five_hour_b",
        kind: "session",
        label: "Session B",
        usedPercent: 55,
        windowDurationMins: 300,
        resetsAt: "2026-11-28T13:00:00.000Z",
      },
    ]);
    expect(resolveCompactFiveHourRemaining(report, claudeInstanceId, now)).toBe(45);
  });

  it("falls back to the selected provider snapshot when same-email dedup omits its instanceId from the report", () => {
    const secondInstanceId = ProviderInstanceId.make("claudeAgent-work");
    const report = makeReport([
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: 30,
        windowDurationMins: 300,
        resetsAt: "2026-11-28T13:00:00.000Z",
      },
    ]);
    const secondProvider: ServerProvider = {
      instanceId: secondInstanceId,
      driver: claudeDriver,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "user@example.com" },
      checkedAt,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 25,
            windowDurationMins: 300,
            resetsAt: "2026-11-28T13:30:00.000Z",
          },
        ],
      },
    };

    expect(resolveCompactFiveHourRemaining(report, secondInstanceId, now, [secondProvider])).toBe(
      75,
    );
  });
});
