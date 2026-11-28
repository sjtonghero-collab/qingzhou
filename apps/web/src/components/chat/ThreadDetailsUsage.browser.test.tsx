import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

vi.mock("../../hooks/useNowMinute", () => ({
  useNowMinute: () => "2026-11-28T05:30",
}));

import { render } from "../../../test/render";
import {
  __resetAntigravityQuotaStoreForTests,
  type AntigravityQuotaEntry,
} from "./antigravityQuotaStore";
import { ThreadDetailsUsage } from "./ThreadDetailsUsage";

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
    checkedAt: "2026-11-28T05:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
}

function installAntigravityQuotaApiMock(
  initialEntries: Record<string, AntigravityQuotaEntry> = {},
) {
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
        queriedAt: "2026-11-28T05:30:00.000Z",
        pools: [
          {
            id: "gemini",
            name: "Gemini Models",
            buckets: [
              {
                window: "5h",
                remainingPercent: instanceId === "antigravity" ? 76 : 38,
                resetsAt: "2026-11-28T07:45:00.000Z",
              },
              {
                window: "weekly",
                remainingPercent: instanceId === "antigravity" ? 94 : 82,
                resetsAt: "2026-12-02T06:30:00.000Z",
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

it("displays both Antigravity accounts alongside official providers in a compact single-row table and refreshes each Antigravity account independently", async () => {
  using api = installAntigravityQuotaApiMock();
  const big = makeAntigravityProvider("antigravity", "Antigravity大号");
  const small = makeAntigravityProvider("antigravity_2", "Antigravity小号");
  const codex: ServerProvider = {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-28T05:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-11-28T05:00:00.000Z",
      windows: [
        {
          id: "5h",
          kind: "session",
          label: "5h",
          usedPercent: 28,
          resetsAt: "2026-11-28T08:35:00.000Z",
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
    <ThreadDetailsUsage
      providerInstanceId={big.instanceId}
      model={null}
      providers={[big, small, codex]}
      sources={[]}
    />,
    { router: "/" },
  );

  await expect.element(screen.getByText("Antigravity大号")).toBeVisible();
  await expect.element(screen.getByText("Antigravity小号")).toBeVisible();
  await expect.element(screen.getByText("Codex")).toBeVisible();
  await expect.element(screen.getByText("72%")).toBeVisible();
  await expect.element(screen.getByText("89%")).toBeVisible();
  await expect.element(screen.getByText("Not checked").first()).toBeVisible();
  await expect.element(screen.getByText("3h5m")).toBeVisible();
  await expect.element(screen.getByText("5d")).toBeVisible();
  expect(api.refreshedIds).toEqual([]);

  await screen.getByRole("button", { name: "Refresh Antigravity大号 quota" }).click();
  await vi.waitFor(() => {
    expect(api.refreshedIds).toEqual(["antigravity"]);
  });
  await expect.element(screen.getByText("76%")).toBeVisible();
  await expect.element(screen.getByText("94%")).toBeVisible();
  await expect.element(screen.getByText(/Checked \d\d:\d\d/)).toBeVisible();
  await expect.element(screen.getByText("2h15m")).toBeVisible();
  await expect.element(screen.getByText("4d")).toBeVisible();
  await expect.element(screen.getByText("38%")).not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Refresh Antigravity小号 quota" }).click();
  await vi.waitFor(() => {
    expect(api.refreshedIds).toEqual(["antigravity", "antigravity_2"]);
  });
  await expect.element(screen.getByText("38%")).toBeVisible();
  await expect.element(screen.getByText("82%")).toBeVisible();
});
