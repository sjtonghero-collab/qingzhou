export interface SyncUpstreamResult {
  readonly status: "merged" | "up-to-date" | "conflict";
  readonly targetRef: string;
  readonly resolvedSha: string;
  readonly headSha: string;
  readonly commitSha?: string;
  readonly conflictFiles: readonly string[];
  readonly discardedWorkflowPaths: readonly string[];
}

export function syncUpstream(options: {
  readonly cwd?: string;
  readonly targetRef: string;
  readonly label?: string | undefined;
  readonly commitMessage?: string | undefined;
}): SyncUpstreamResult;
