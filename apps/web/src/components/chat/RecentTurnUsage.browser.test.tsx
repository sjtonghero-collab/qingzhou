import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ProviderTurn,
  type ScopedThreadRef,
  type ServerProvider,
  type UsageLimitsReport,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";

const threadAtomKey = (ref: ScopedThreadRef) => `${ref.environmentId}:${ref.threadId}`;
const quietThreadAtomByKey = Atom.family((_key: string) =>
  Atom.make<unknown>(null).pipe(Atom.keepAlive),
);
const quietThreadAccesses: string[] = [];

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadDetails: {
      ...actual.environmentThreadDetails,
      quietThreadAtom: ((ref: ScopedThreadRef) => {
        const key = threadAtomKey(ref);
        quietThreadAccesses.push(key);
        return quietThreadAtomByKey(key);
      }) as never,
    },
  };
});

import { ComposerUsageLimitsButton, usageLimitsBannerItem } from "./ComposerUsageLimits";
import { RecentTurnUsage, useThreadProviderTurn } from "./RecentTurnUsage";
import { ThreadDetailsUsage } from "./ThreadDetailsUsage";

const environmentId = EnvironmentId.make("env-local");
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const claudeInstanceId = ProviderInstanceId.make("claudeAgent");

it("shows only gauge icon without NaN% or 0% when provider reports no 5h quota", async () => {
  const onClick = vi.fn();
  await using screen = await render(
    <div>
      <ComposerUsageLimitsButton remaining={undefined} onClick={onClick} />
      <ComposerUsageLimitsButton remaining={Number.NaN} onClick={onClick} />
    </div>,
  );

  const buttons = screen.container.querySelectorAll("button");
  expect(buttons).toHaveLength(2);
  for (const button of buttons) {
    expect(button.querySelector("svg")).not.toBeNull();
    expect(button.textContent?.trim()).toBe("");
    expect(button.textContent).not.toContain("NaN");
    expect(button.textContent).not.toContain("undefined");
    expect(button.textContent).not.toContain("0%");
  }
});

it("renders 5h remaining percentage without '5h' label and shows clean two-line popover without pacing markers", async () => {
  const onClick = vi.fn();
  const report: UsageLimitsReport = {
    createdAt: "2026-11-28T10:00:00.000Z",
    accounts: [
      {
        id: claudeInstanceId,
        driver: claudeDriver,
        label: "Claude",
        instanceId: claudeInstanceId,
        limits: {
          checkedAt: "2026-11-28T09:59:00.000Z",
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 36,
              windowDurationMins: 300,
              resetsAt: "2026-11-28T12:15:00.000Z",
            },
            {
              id: "seven_day",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 22,
              windowDurationMins: 10_080,
              resetsAt: "2026-12-03T10:00:00.000Z",
            },
          ],
        },
      },
    ],
    notices: [],
  };
  const banner = usageLimitsBannerItem("limits-test", report, environmentId, () => {});
  const provider: ServerProvider = {
    instanceId: claudeInstanceId,
    driver: claudeDriver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-28T09:59:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: report.accounts[0]!.limits,
  };

  await using screen = await render(
    <div>
      <ComposerUsageLimitsButton remaining={64} onClick={onClick} />
      <div data-testid="banner-body">{banner.children}</div>
      <div data-testid="details-usage">
        <ThreadDetailsUsage
          providerInstanceId={claudeInstanceId}
          model={null}
          providers={[provider]}
          sources={[]}
        />
      </div>
    </div>,
  );

  // Composer button: pure percentage without "5h" or "5 小时"
  const pill = screen.getByRole("button", { name: "Usage limits" });
  await expect.element(pill).toHaveTextContent("64%");
  const pillText = screen.container.querySelector("button")?.textContent ?? "";
  expect(pillText).toBe("64%");
  expect(pillText).not.toMatch(/5\s*h|5\s*小时/i);

  // Clean two-line popover body: 5h & weekly remaining + reset time, no bars, no pacing ticks, no trend icons
  const bannerBody = screen.container.querySelector("[data-testid='banner-body']");
  expect(bannerBody).not.toBeNull();
  expect(bannerBody?.textContent).toContain("Session");
  expect(bannerBody?.textContent).toContain("64% left");
  expect(bannerBody?.textContent).toContain("Weekly");
  expect(bannerBody?.textContent).toContain("78% left");
  expect(bannerBody?.textContent).toMatch(/resets in/i);
  expect(bannerBody?.querySelector("[role='img']")).toBeNull();
  expect(bannerBody?.querySelector("svg")).toBeNull();
  expect(bannerBody?.textContent).not.toMatch(/pace|even spending/i);

  // Clean session details usage section: clean text rows without bar/tick/pace
  const detailsUsage = screen.container.querySelector("[data-testid='details-usage']");
  expect(detailsUsage).not.toBeNull();
  expect(detailsUsage?.textContent).toContain("Session");
  expect(detailsUsage?.textContent).toContain("64%");
  expect(detailsUsage?.textContent).toContain("Weekly");
  expect(detailsUsage?.textContent).toContain("78%");
  expect(detailsUsage?.querySelector("[data-usage-bar]")).toBeNull();
  expect(detailsUsage?.querySelector("[data-pace-tick]")).toBeNull();
  expect(detailsUsage?.textContent).not.toMatch(/Ahead of pace|On pace|Under pace/i);
});

it("displays the reported model and distinguishes new input, cache read, and output", async () => {
  await using screen = await render(
    <RecentTurnUsage
      turn={{
        model: "gateway-alias",
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          models: ["actual-model"],
          inputTokens: 100,
          cachedInputTokens: 60,
          outputTokens: 20,
          reasoningTokens: 5,
          hasSubagents: false,
        },
      }}
    />,
  );

  await screen.getByRole("button", { name: "Turn usage" }).click();
  const dialog = page.getByRole("dialog", { name: "Turn usage" });
  await expect.element(dialog.getByText("actual-model", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("New input tokens", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("40", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Cache read tokens", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("60", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Output tokens", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("20", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("5", { exact: true })).toBeVisible();
});

it("renders separate subagent usage row when turn/thread reports subagent usage, and hides it otherwise", async () => {
  // Case 1: Turn reports native subagents via hasSubagents + otherUsage
  await using withNativeSubagents = await render(
    <RecentTurnUsage
      turn={{
        model: "claude-sonnet-4-6",
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          models: ["claude-sonnet-4-6"],
          inputTokens: 1_000,
          cachedInputTokens: 600,
          outputTokens: 200,
          hasSubagents: true,
          otherUsage: { inputTokens: 330, outputTokens: 120 },
        },
      }}
    />,
  );

  await withNativeSubagents.getByRole("button", { name: "Turn usage" }).click();
  const nativeDialog = page.getByRole("dialog", { name: "Turn usage" });
  await expect.element(nativeDialog.getByText("Subagent", { exact: true })).toBeVisible();
  await expect.element(nativeDialog.getByText(/330/)).toBeVisible();
  await expect.element(nativeDialog.getByText(/120/)).toBeVisible();
  await withNativeSubagents.unmount();

  // Case 2: Child subagent threads report full breakdown (new input / cache / output)
  await using withChildSubagents = await render(
    <RecentTurnUsage
      recent
      turn={{
        model: "claude-sonnet-4-6",
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          models: ["claude-sonnet-4-6"],
          inputTokens: 500,
          cachedInputTokens: 300,
          outputTokens: 80,
          hasSubagents: false,
        },
      }}
      subagentUsage={{
        inputTokens: 2_000,
        cachedInputTokens: 1_500,
        outputTokens: 350,
      }}
    />,
  );

  await withChildSubagents.getByRole("button", { name: "Latest turn usage" }).click();
  const childDialog = page.getByRole("dialog", { name: "Latest turn usage" });
  await expect.element(childDialog.getByText("Subagent", { exact: true })).toBeVisible();
  await expect.element(childDialog.getByText(/500/)).toBeVisible();
  await expect.element(childDialog.getByText(/1,500/)).toBeVisible();
  await expect.element(childDialog.getByText(/350/)).toBeVisible();
  await withChildSubagents.unmount();

  // Case 3: No subagent data (including hasSubagents: false with zero otherUsage) -> subagent row completely omitted
  await using withoutSubagents = await render(
    <RecentTurnUsage
      turn={{
        model: "claude-sonnet-4-6",
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          models: ["claude-sonnet-4-6"],
          inputTokens: 400,
          cachedInputTokens: 100,
          outputTokens: 50,
          hasSubagents: false,
          otherUsage: { inputTokens: 0, outputTokens: 0 },
        },
      }}
    />,
  );

  await withoutSubagents.getByRole("button", { name: "Turn usage" }).click();
  const noSubagentDialog = page.getByRole("dialog", { name: "Turn usage" });
  await expect.element(noSubagentDialog.getByText("300", { exact: true })).toBeVisible();
  expect(document.querySelector("[data-subagent-usage-row]")).toBeNull();
  expect(document.body.textContent).not.toContain("Subagent");
});

it("lazily subscribes to child subagent threads on popover open and reacts when child data loads", async () => {
  quietThreadAccesses.length = 0;
  const parentRef: ScopedThreadRef = {
    environmentId,
    threadId: ThreadId.make("parent-reactive"),
  };
  const childRef: ScopedThreadRef = {
    environmentId,
    threadId: ThreadId.make("child-reactive"),
  };
  const runId = RunId.make("run-reactive");
  const attemptId = RunAttemptId.make("attempt-reactive");
  const turnId = ProviderTurnId.make("turn-reactive");

  const parentTurn = {
    id: turnId,
    runAttemptId: attemptId,
    model: "claude-sonnet-4-6",
    turnTokenUsage: {
      usageScope: "main_agent" as const,
      usageStatus: "complete" as const,
      models: ["claude-sonnet-4-6"],
      inputTokens: 1_200,
      cachedInputTokens: 800,
      outputTokens: 180,
      // Zero native otherUsage must still allow provider_native child thread fallback
      hasSubagents: true,
      otherUsage: { inputTokens: 0, outputTokens: 0 },
    },
  };

  appAtomRegistry.set(quietThreadAtomByKey(threadAtomKey(parentRef)), {
    projection: {
      attempts: [{ id: attemptId, runId }],
      subagents: [{ runId, origin: "provider_native", childThreadId: childRef.threadId }],
      providerTurns: [parentTurn],
    },
  });
  appAtomRegistry.set(quietThreadAtomByKey(threadAtomKey(childRef)), null);

  await using screen = await render(
    <AppAtomRegistryProvider>
      <RecentTurnUsage recent threadRef={parentRef} turn={parentTurn} />
    </AppAtomRegistryProvider>,
  );

  // Before opening the popover, child thread atom must NOT have been accessed.
  expect(quietThreadAccesses).not.toContain(threadAtomKey(childRef));

  await screen.getByRole("button", { name: "Latest turn usage" }).click();
  const dialog = page.getByRole("dialog", { name: "Latest turn usage" });
  await expect.element(dialog.getByText("400", { exact: true })).toBeVisible();
  expect(quietThreadAccesses).toContain(threadAtomKey(childRef));
  // Child thread is still null -> subagent row hidden for now
  expect(document.querySelector("[data-subagent-usage-row]")).toBeNull();

  // Child thread finishes loading -> open popover reactively renders the subagent row
  await act(async () => {
    appAtomRegistry.set(quietThreadAtomByKey(threadAtomKey(childRef)), {
      projection: {
        providerTurns: [
          {
            turnTokenUsage: {
              usageScope: "main_agent",
              usageStatus: "complete",
              hasSubagents: false,
              inputTokens: 2_500,
              cachedInputTokens: 1_900,
              outputTokens: 420,
            },
          },
        ],
      },
    });
  });

  await expect.element(dialog.getByText("Subagent", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText(/600/)).toBeVisible();
  await expect.element(dialog.getByText(/1,900/)).toBeVisible();
  await expect.element(dialog.getByText(/420/)).toBeVisible();
});

it("keeps historical turn selectors from re-rendering when unrelated turns update on the thread", async () => {
  const threadRef: ScopedThreadRef = {
    environmentId,
    threadId: ThreadId.make("parent-narrow-selector"),
  };
  const oldTurnId = ProviderTurnId.make("turn-old");
  const newTurnId = ProviderTurnId.make("turn-new");
  const oldTurn = {
    id: oldTurnId,
    model: "claude-sonnet-4-6",
    turnTokenUsage: {
      usageScope: "main_agent",
      usageStatus: "complete",
      hasSubagents: false,
      inputTokens: 100,
      outputTokens: 25,
    },
  } as unknown as OrchestrationV2ProviderTurn;

  appAtomRegistry.set(quietThreadAtomByKey(threadAtomKey(threadRef)), {
    projection: {
      providerTurns: [oldTurn],
    },
  });

  let renderCount = 0;
  function Probe() {
    renderCount += 1;
    const turn = useThreadProviderTurn(threadRef, oldTurnId);
    return <span data-testid="probe">{turn?.turnTokenUsage?.outputTokens ?? "none"}</span>;
  }

  await using screen = await render(
    <AppAtomRegistryProvider>
      <Probe />
    </AppAtomRegistryProvider>,
  );

  await expect.element(screen.getByTestId("probe")).toHaveTextContent("25");
  expect(renderCount).toBe(1);

  // Append a brand-new turn while keeping `oldTurn`'s object identity intact
  await act(async () => {
    appAtomRegistry.set(quietThreadAtomByKey(threadAtomKey(threadRef)), {
      projection: {
        providerTurns: [
          oldTurn,
          {
            id: newTurnId,
            model: "claude-sonnet-4-6",
            turnTokenUsage: {
              usageScope: "main_agent",
              usageStatus: "complete",
              hasSubagents: false,
              inputTokens: 999,
              outputTokens: 88,
            },
          },
        ],
      },
    });
  });

  expect(renderCount).toBe(1);
});
