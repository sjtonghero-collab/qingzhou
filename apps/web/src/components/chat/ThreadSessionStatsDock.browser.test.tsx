import type { OrchestrationV2ProviderTurn, OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThreadSessionStatsDock } from "./ThreadSessionStatsDock";

const dt = (iso: string) => DateTime.makeUnsafe(iso);

it("renders the centered bottom dock pill and opens both overview and tokens/cache popovers on hover", async () => {
  const projection = {
    providerTurns: [
      {
        id: "turn-1",
        providerThreadId: "pt-1",
        nodeId: "node-1",
        runAttemptId: "attempt-1",
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: dt("2026-11-28T10:00:00.000Z"),
        completedAt: dt("2026-11-28T10:00:30.000Z"),
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: false,
          inputTokens: 39_200,
          cachedInputTokens: 33_712,
          outputTokens: 3_600,
        },
      } as OrchestrationV2ProviderTurn,
    ],
    turnItems: [
      {
        id: "r-1",
        type: "reasoning",
        startedAt: dt("2026-11-28T10:00:00.000Z"),
        completedAt: dt("2026-11-28T10:00:06.000Z"),
      },
      {
        id: "c-1",
        type: "command_execution",
        startedAt: dt("2026-11-28T10:00:06.000Z"),
        completedAt: dt("2026-11-28T10:00:18.000Z"),
      },
    ] as unknown as OrchestrationV2TurnItem[],
  };

  await using screen = await render(<ThreadSessionStatsDock projection={projection} />);

  await expect.element(screen.getByText(/1 turns · 1 steps · 200 tok\/s/)).toBeVisible();
  await expect.element(screen.getByText("42.8K tokens · cache 86%")).toBeVisible();

  await screen.getByRole("button", { name: /1 turns · 1 steps/ }).hover();
  await expect.element(page.getByText("Session overview")).toBeVisible();
  await expect.element(page.getByText("Avg 200 tok/s")).toBeVisible();
  await expect.element(page.getByText(/Thinking 20%/)).toBeVisible();
  await expect.element(page.getByText(/Tools 40%/)).toBeVisible();

  await screen.getByRole("button", { name: "42.8K tokens · cache 86%" }).hover();
  await expect.element(page.getByText("Tokens & cache")).toBeVisible();
  await expect.element(page.getByText("Hit 86%")).toBeVisible();
  await expect.element(page.getByText("42.8K", { exact: true })).toBeVisible();
  await expect.element(page.getByText("33.7K", { exact: true })).toBeVisible();
});
