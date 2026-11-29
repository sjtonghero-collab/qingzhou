import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

vi.mock("../../hooks/useNowMinute", () => ({
  useNowMinute: () => "2026-11-28T15:30",
}));

import { render } from "../../../test/render";
import {
  __resetAntigravityQuotaStoreForTests,
  type AntigravityQuotaEntry,
} from "./antigravityQuotaStore";
import { compactCapsuleLabel, HeaderQuotaCapsules } from "./HeaderQuotaCapsules";

function makeAntigravityProvider(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("antigravity"),
    displayName,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-28T15:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
}

function installQuotaApiMock(initialEntries: Record<string, AntigravityQuotaEntry> = {}) {
  __resetAntigravityQuotaStoreForTests();
  const entries: Record<string, AntigravityQuotaEntry> = { ...initialEntries };
  const refreshedIds: string[] = [];

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const pathname = new URL(url, window.location.origin).pathname;

    if (pathname === "/api/qingzhou/antigravity-quota" && method === "GET") {
      return Response.json({ entries });
    }

    if (pathname === "/api/qingzhou/antigravity-quota/refresh" && method === "POST") {
      const body = init?.body ? (JSON.parse(String(init.body)) as { instanceId: string }) : null;
      const instanceId = body?.instanceId ?? "";
      refreshedIds.push(instanceId);
      const next: AntigravityQuotaEntry = {
        instanceId,
        queriedAt: "2026-11-28T15:30:00.000Z",
        pools: [
          {
            id: "gemini",
            name: "Gemini Models",
            buckets: [
              {
                window: "5h",
                remainingPercent: instanceId === "antigravity" ? 88 : 42,
                resetsAt: "2026-11-28T19:39:00.000Z",
              },
              {
                window: "weekly",
                remainingPercent: instanceId === "antigravity" ? 15 : 0,
                resetsAt: "2026-12-03T07:15:00.000Z",
              },
            ],
          },
          {
            id: "claude",
            name: "Claude and GPT models",
            buckets: [
              {
                window: "5h",
                remainingPercent: 100,
                resetsAt: null,
              },
              {
                window: "weekly",
                remainingPercent: instanceId === "antigravity" ? 32 : 50,
                resetsAt: "2026-12-03T16:21:00.000Z",
              },
            ],
          },
        ],
      };
      entries[instanceId] = next;
      return Response.json({ entry: next, entries });
    }

    return new Response("Not Found", { status: 404 });
  });

  vi.stubGlobal("fetch", fetchMock);

  return {
    refreshedIds,
    [Symbol.dispose]() {
      __resetAntigravityQuotaStoreForTests();
      vi.unstubAllGlobals();
    },
  };
}

it("shortens common account display names cleanly for top-bar capsules", () => {
  expect(compactCapsuleLabel("Antigravity大号")).toBe("大号");
  expect(compactCapsuleLabel("Antigravity小号")).toBe("小号");
  expect(compactCapsuleLabel("magpie · Codex")).toBe("Codex");
  expect(compactCapsuleLabel("Codex")).toBe("Codex");
});

it("renders 5h capsules in the header and shows both Gemini and Claude pools with independent refresh in the popover", async () => {
  using api = installQuotaApiMock({
    antigravity: {
      instanceId: "antigravity",
      queriedAt: "2026-11-28T15:14:00.000Z",
      pools: [
        {
          id: "gemini",
          name: "Gemini Models",
          buckets: [
            { window: "5h", remainingPercent: 99, resetsAt: "2026-11-28T19:39:00.000Z" },
            { window: "weekly", remainingPercent: 15, resetsAt: "2026-12-03T07:15:00.000Z" },
          ],
        },
        {
          id: "claude",
          name: "Claude and GPT models",
          buckets: [
            { window: "5h", remainingPercent: 100, resetsAt: null },
            { window: "weekly", remainingPercent: 32, resetsAt: "2026-12-03T16:21:00.000Z" },
          ],
        },
      ],
    },
    antigravity_2: {
      instanceId: "antigravity_2",
      queriedAt: "2026-11-28T15:13:00.000Z",
      pools: [
        {
          id: "gemini",
          name: "Gemini Models",
          buckets: [
            { window: "weekly", remainingPercent: 0, resetsAt: "2026-12-03T09:34:00.000Z" },
          ],
        },
        {
          id: "claude",
          name: "Claude and GPT models",
          buckets: [
            { window: "5h", remainingPercent: 100, resetsAt: null },
            { window: "weekly", remainingPercent: 50, resetsAt: "2026-12-02T13:22:00.000Z" },
          ],
        },
      ],
    },
  });

  const big = makeAntigravityProvider("antigravity", "Antigravity大号");
  const small = makeAntigravityProvider("antigravity_2", "Antigravity小号");
  const codex: ServerProvider = {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "magpie · Codex",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-28T15:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-11-28T15:00:00.000Z",
      windows: [
        {
          id: "5h",
          kind: "session",
          label: "5h",
          usedPercent: 28,
          resetsAt: "2026-11-28T18:35:00.000Z",
        },
        {
          id: "wk",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 11,
          resetsAt: "2026-12-03T06:30:00.000Z",
        },
      ],
    },
  };

  await using screen = await render(
    <HeaderQuotaCapsules
      providerInstanceId={big.instanceId}
      model="gemini-4-neon"
      providers={[big, small, codex]}
      sources={[]}
    />,
    { router: "/" },
  );

  // Header capsules show shortened names and 5h values (99%, 0% fallback for exhausted Gemini, 72% for Codex).
  await expect.element(screen.getByText("大号")).toBeVisible();
  await expect.element(screen.getByText("99%")).toBeVisible();
  await expect.element(screen.getByText("小号")).toBeVisible();
  await expect.element(screen.getByText("0%")).toBeVisible();
  await expect.element(screen.getByText("Codex")).toBeVisible();
  await expect.element(screen.getByText("72%")).toBeVisible();
  expect(api.refreshedIds).toEqual([]);

  // Open the popover and confirm both Gemini & Claude pools render directly.
  await screen.getByRole("button", { name: "Quota and resets" }).click();
  await expect.element(page.getByText("Quota & resets")).toBeVisible();
  await expect.element(page.getByText("Antigravity大号")).toBeVisible();
  await expect.element(page.getByText("Antigravity小号")).toBeVisible();
  await expect.element(page.getByText("Claude").first()).toBeVisible();
  await expect.element(page.getByText("32%")).toBeVisible();
  await expect.element(page.getByText("50%")).toBeVisible();

  // Refresh only Antigravity大号; Antigravity小号 must NOT be refreshed.
  await page.getByRole("button", { name: "Refresh Antigravity大号 quota" }).click();
  await vi.waitFor(() => {
    expect(api.refreshedIds).toEqual(["antigravity"]);
  });
  await expect.element(page.getByText("88%").first()).toBeVisible();
});

it("shows Claude only for a provider with readable usage windows", async () => {
  const claude = {
    ...makeAntigravityProvider("claudeAgent", "Claude Code"),
    driver: ProviderDriverKind.make("claudeAgent"),
  };
  const unsubscribed = { ...claude, instanceId: ProviderInstanceId.make("unused-claude") };
  const subscribed: ServerProvider = {
    ...claude,
    usageLimits: {
      checkedAt: "2026-11-28T15:00:00.000Z",
      windows: [
        { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 12 },
        { id: "seven_day_sonnet", kind: "weekly", label: "Weekly · Sonnet", usedPercent: 30 },
      ],
    },
  };
  await using screen = await render(
    <HeaderQuotaCapsules
      providerInstanceId={claude.instanceId}
      model={null}
      providers={[subscribed, unsubscribed]}
      sources={[]}
    />,
    { router: "/" },
  );
  await expect.element(screen.getByText("Claude", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("88%")).toBeVisible();
  await screen.getByRole("button", { name: "Quota and resets" }).click();
  await expect.element(page.getByText("Sonnet")).toBeVisible();
  await expect.element(page.getByText("70%")).toBeVisible();
});
