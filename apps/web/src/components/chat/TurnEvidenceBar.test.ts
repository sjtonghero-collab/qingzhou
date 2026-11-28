import { describe, expect, it } from "vite-plus/test";

import { extractTurnEvidence } from "./TurnEvidenceBar";

describe("extractTurnEvidence", () => {
  it("returns null for pure Q&A turns with no code changes or verification commands", () => {
    const result = extractTurnEvidence({
      runId: "run-qa",
      turnItems: [
        {
          id: "msg-1",
          runId: "run-qa",
          type: "assistant_message",
          text: "Here is a plain explanation without files or tests.",
        },
      ],
    });
    expect(result).toBeNull();
  });

  it("summarizes passed tests, checks, builds, changed files, and images for the matching run only", () => {
    const result = extractTurnEvidence({
      runId: "run-2",
      workspaceRoot: "D:\\repo",
      turnItems: [
        {
          id: "cmd-old",
          runId: "run-1",
          type: "command_execution",
          input: "vp test run old.test.ts",
          status: "failed",
          exitCode: 1,
        },
        {
          id: "cmd-test",
          runId: "run-2",
          type: "command_execution",
          input: "vp test run App.test.ts",
          status: "completed",
          exitCode: 0,
        },
        {
          id: "cmd-lint",
          runId: "run-2",
          type: "command_execution",
          input: "vp lint && vp run typecheck",
          status: "completed",
          exitCode: 0,
        },
        {
          id: "cmd-build",
          runId: "run-2",
          type: "command_execution",
          input: "flutter build apk --release",
          status: "completed",
          exitCode: 0,
        },
        {
          id: "msg-2",
          runId: "run-2",
          type: "assistant_message",
          text: "Saved screenshot at `D:\\shots\\v18.png` and package `D:\\dist\\app.apk`.",
        },
      ],
      checkpoints: [
        {
          runId: "run-2",
          files: [
            { path: "src/a.ts", additions: 10, deletions: 2 },
            { path: "src/b.ts", additions: 5, deletions: 1 },
          ],
        },
      ],
    });

    expect(result).toEqual({
      testsPassed: 1,
      testsFailed: 0,
      checksPassed: 1,
      checksFailed: 0,
      buildsPassed: 1,
      buildsFailed: 0,
      skippedTests: false,
      changedFileCount: 2,
      imageCount: 1,
      packageCount: 1,
      hasArtifacts: true,
    });
  });

  it("flags skippedTests when files were edited without running any test command", () => {
    const result = extractTurnEvidence({
      runId: "run-edit-only",
      checkpoints: [
        {
          runId: "run-edit-only",
          files: [{ path: "src/ui.tsx", additions: 8, deletions: 4 }],
        },
      ],
      turnItems: [],
    });

    expect(result).toMatchObject({
      skippedTests: true,
      changedFileCount: 1,
      testsPassed: 0,
      testsFailed: 0,
    });
  });

  it("records test failure when exitCode is non-zero or outputIndicatesFailure is true", () => {
    const result = extractTurnEvidence({
      runId: "run-fail",
      turnItems: [
        {
          id: "cmd-1",
          runId: "run-fail",
          type: "command_execution",
          input: "pnpm test",
          status: "completed",
          exitCode: 1,
        },
      ],
    });

    expect(result).toMatchObject({
      testsFailed: 1,
      testsPassed: 0,
      skippedTests: false,
    });
  });
});
