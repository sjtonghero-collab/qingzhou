import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { AlertTriangleIcon, CheckIcon, ChevronRightIcon, XIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useThreadCheckpointSummaries, useTimelineVisibleTurnItems } from "~/state/entities";

import {
  extractThreadArtifacts,
  type ArtifactCheckpointInput,
  type ArtifactTurnItemInput,
} from "../artifacts/extractThreadArtifacts";

export interface TurnEvidenceCommandItem extends ArtifactTurnItemInput {
  readonly input?: string | undefined;
  readonly status?: string | undefined;
  readonly exitCode?: number | undefined;
  readonly outputIndicatesFailure?: boolean | undefined;
}

export interface TurnEvidenceSummary {
  readonly testsPassed: number;
  readonly testsFailed: number;
  readonly checksPassed: number;
  readonly checksFailed: number;
  readonly buildsPassed: number;
  readonly buildsFailed: number;
  readonly skippedTests: boolean;
  readonly changedFileCount: number;
  readonly imageCount: number;
  readonly packageCount: number;
  readonly hasArtifacts: boolean;
}

const TEST_CMD_PATTERN =
  /(?:\bvp(?:\.cmd)?|\bpnpm|\bnpm|\byarn|\bflutter(?:\.bat)?|\bpytest|\bvitest|\bcargo|\bgradlew(?:\.bat)?)\s+(?:run\s+)?test\b|\bvitest\b|\bpytest\b/i;

const CHECK_CMD_PATTERN =
  /(?:\bvp(?:\.cmd)?\s+lint\b|\boxlint\b|\beslint\b|\bflutter(?:\.bat)?\s+analyze\b|\btypecheck\b|\btsc\b|\btsgo\b|\beffect-tsgo\b|\bknip(?::check)?\b|\bi18n:check\b)/i;

const BUILD_CMD_PATTERN =
  /(?:\bflutter(?:\.bat)?\s+build\b|\bgradlew(?:\.bat)?\s+.*assemble|\belectron-builder\b|\b(?:vp(?:\.cmd)?|pnpm|npm|yarn|vite)\s+(?:run\s+)?build\b|\bgh\s+workflow\s+run\b)/i;

function isCommandFailed(item: TurnEvidenceCommandItem): boolean {
  if (item.status === "failed") return true;
  if (item.outputIndicatesFailure === true) return true;
  if (typeof item.exitCode === "number" && item.exitCode !== 0) return true;
  return false;
}

function isCommandFinished(item: TurnEvidenceCommandItem): boolean {
  return (
    item.status === "completed" || item.status === "failed" || typeof item.exitCode === "number"
  );
}

export function extractTurnEvidence(input: {
  readonly runId: string;
  readonly turnItems: ReadonlyArray<TurnEvidenceCommandItem>;
  readonly checkpoints?: ReadonlyArray<ArtifactCheckpointInput>;
  readonly workspaceRoot?: string | null;
}): TurnEvidenceSummary | null {
  const runTurnItems = input.turnItems.filter((item) => item.runId === input.runId);
  const runCheckpoints = (input.checkpoints ?? []).filter((cp) => cp.runId === input.runId);

  let testsPassed = 0;
  let testsFailed = 0;
  let checksPassed = 0;
  let checksFailed = 0;
  let buildsPassed = 0;
  let buildsFailed = 0;

  for (const item of runTurnItems) {
    if (item.type !== "command_execution" || !item.input?.trim()) continue;
    if (!isCommandFinished(item)) continue;

    const cmd = item.input;
    const failed = isCommandFailed(item);

    if (TEST_CMD_PATTERN.test(cmd)) {
      if (failed) testsFailed += 1;
      else testsPassed += 1;
    }
    if (CHECK_CMD_PATTERN.test(cmd)) {
      if (failed) checksFailed += 1;
      else checksPassed += 1;
    }
    if (BUILD_CMD_PATTERN.test(cmd)) {
      if (failed) buildsFailed += 1;
      else buildsPassed += 1;
    }
  }

  const artifacts = extractThreadArtifacts({
    turnItems: runTurnItems,
    checkpoints: runCheckpoints,
    workspaceRoot: input.workspaceRoot ?? null,
  });

  const changedFileCount = artifacts.changedFiles.length;
  const imageCount = artifacts.generatedFiles.filter((file) => file.kind === "image").length;
  const packageCount = artifacts.generatedFiles.filter((file) => file.kind === "package").length;
  const hasArtifacts =
    changedFileCount > 0 ||
    artifacts.generatedFiles.length > 0 ||
    artifacts.externalLinks.length > 0;

  const hasCommands =
    testsPassed + testsFailed + checksPassed + checksFailed + buildsPassed + buildsFailed > 0;

  if (!hasCommands && changedFileCount === 0 && imageCount === 0 && packageCount === 0) {
    return null;
  }

  const skippedTests = changedFileCount > 0 && testsPassed === 0 && testsFailed === 0;

  return {
    testsPassed,
    testsFailed,
    checksPassed,
    checksFailed,
    buildsPassed,
    buildsFailed,
    skippedTests,
    changedFileCount,
    imageCount,
    packageCount,
    hasArtifacts,
  };
}

export function TurnEvidenceBar(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly runId: string;
  readonly workspaceRoot?: string | undefined;
}) {
  const gt = useGT();
  const turnItems = useTimelineVisibleTurnItems(props.threadRef);
  const checkpoints = useThreadCheckpointSummaries(props.threadRef);

  const evidence = extractTurnEvidence({
    runId: props.runId,
    turnItems: turnItems.map((entry) => entry.item as TurnEvidenceCommandItem),
    checkpoints,
    workspaceRoot: props.workspaceRoot ?? null,
  });

  if (!evidence) return null;

  const hasError =
    evidence.testsFailed > 0 || evidence.checksFailed > 0 || evidence.buildsFailed > 0;
  const hasWarning = !hasError && evidence.skippedTests;

  return (
    <div
      data-turn-evidence-bar="true"
      className={cn(
        "mt-2 flex flex-wrap items-center gap-1.5 rounded-lg border bg-muted/25 px-2 py-1 text-2xs",
        hasError ? "border-destructive/35" : hasWarning ? "border-warning/35" : "border-border/75",
      )}
    >
      {evidence.testsFailed > 0 ? (
        <span className="inline-flex items-center gap-1 rounded bg-destructive/15 px-1.5 py-0.5 font-medium text-destructive">
          <XIcon aria-hidden="true" className="size-3" />
          <span>{gt("Tests failed ({count})", { count: evidence.testsFailed })}</span>
        </span>
      ) : evidence.testsPassed > 0 ? (
        <span className="inline-flex items-center gap-1 rounded bg-success/15 px-1.5 py-0.5 font-medium text-success">
          <CheckIcon aria-hidden="true" className="size-3" />
          <span>{gt("Tests passed")}</span>
        </span>
      ) : evidence.skippedTests ? (
        <span className="inline-flex items-center gap-1 rounded bg-warning/15 px-1.5 py-0.5 font-medium text-warning">
          <AlertTriangleIcon aria-hidden="true" className="size-3" />
          <span>{gt("No tests run")}</span>
        </span>
      ) : null}

      {evidence.checksFailed > 0 ? (
        <span className="inline-flex items-center gap-1 rounded bg-destructive/15 px-1.5 py-0.5 font-medium text-destructive">
          <XIcon aria-hidden="true" className="size-3" />
          <span>{gt("Checks failed")}</span>
        </span>
      ) : evidence.checksPassed > 0 ? (
        <span className="inline-flex items-center gap-1 rounded bg-success/15 px-1.5 py-0.5 font-medium text-success">
          <CheckIcon aria-hidden="true" className="size-3" />
          <span>{gt("Checks passed")}</span>
        </span>
      ) : null}

      {evidence.buildsFailed > 0 ? (
        <span className="inline-flex items-center gap-1 rounded bg-destructive/15 px-1.5 py-0.5 font-medium text-destructive">
          <XIcon aria-hidden="true" className="size-3" />
          <span>{gt("Build failed")}</span>
        </span>
      ) : evidence.buildsPassed > 0 ? (
        <span className="inline-flex items-center gap-1 rounded bg-success/15 px-1.5 py-0.5 font-medium text-success">
          <CheckIcon aria-hidden="true" className="size-3" />
          <span>{gt("Build succeeded")}</span>
        </span>
      ) : null}

      {evidence.changedFileCount > 0 ? (
        <span className="inline-flex items-center rounded bg-muted/70 px-1.5 py-0.5 text-muted-foreground tabular-nums">
          {gt("{count} files changed", { count: evidence.changedFileCount })}
        </span>
      ) : null}

      {evidence.imageCount > 0 ? (
        <span className="inline-flex items-center rounded bg-muted/70 px-1.5 py-0.5 text-muted-foreground tabular-nums">
          {gt("{count} images", { count: evidence.imageCount })}
        </span>
      ) : null}

      {evidence.packageCount > 0 ? (
        <span className="inline-flex items-center rounded bg-muted/70 px-1.5 py-0.5 text-muted-foreground tabular-nums">
          {gt("{count} packages", { count: evidence.packageCount })}
        </span>
      ) : null}

      {evidence.hasArtifacts && props.threadRef ? (
        <button
          type="button"
          className="ms-auto inline-flex cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 font-medium text-info outline-none hover:bg-info/10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={() => {
            if (props.threadRef) {
              useRightPanelStore.getState().open(props.threadRef, "artifacts");
            }
          }}
        >
          <span>{gt("Turn artifacts")}</span>
          <ChevronRightIcon aria-hidden="true" className="size-3" />
        </button>
      ) : null}
    </div>
  );
}
