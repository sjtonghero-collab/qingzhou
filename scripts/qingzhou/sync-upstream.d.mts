export const UPSTREAM_SYNC_STATE_REL_PATH: ".qingzhou/upstream-sync.json";

export interface UpstreamSyncState {
  readonly upstreamRepo: string;
  readonly lastSyncedSha: string;
  readonly lastSyncedTag: string;
  readonly syncedAt: string;
}

export interface SyncUpstreamResult {
  readonly status: "merged" | "up-to-date" | "conflict";
  readonly targetRef: string;
  readonly resolvedSha: string;
  readonly headSha: string;
  readonly lastSyncedSha: string;
  readonly commitSha?: string;
  readonly conflictFiles: readonly string[];
  readonly discardedWorkflowPaths: readonly string[];
}

export function readUpstreamSyncState(cwd?: string): UpstreamSyncState;

export function syncUpstream(options: {
  readonly cwd?: string;
  readonly targetRef: string;
  readonly label?: string | undefined;
  readonly commitMessage?: string | undefined;
  readonly now?: Date | string | number | undefined;
}): SyncUpstreamResult;
