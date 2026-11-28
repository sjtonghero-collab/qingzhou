export interface UpstreamReleaseRef {
  readonly tag: string;
  readonly sha: string;
  readonly publishedAt?: string | null;
}

export interface UpstreamSyncDecision {
  readonly shouldSync: boolean;
  readonly reason:
    | "urgent-stable"
    | "daily-nightly"
    | "manual-nightly"
    | "up-to-date"
    | "outside-daily-window";
  readonly targetRef: string | null;
  readonly targetTag: string | null;
  readonly stableTag: string | null;
  readonly stableSha: string | null;
  readonly nightlyTag: string | null;
  readonly nightlySha: string | null;
}

export function isInDailySyncWindow(now: Date | string | number): boolean;

export function decideUpstreamSync(input: {
  readonly latestStable?: UpstreamReleaseRef | null;
  readonly latestNightly?: UpstreamReleaseRef | null;
  readonly upstreamMainSha?: string | null;
  readonly isStableMerged: boolean;
  readonly isNightlyMerged: boolean;
  readonly isStableContainedInNightly?: boolean;
  readonly forceNightly?: boolean;
  readonly now: Date | string | number;
}): UpstreamSyncDecision;

export function fetchUpstreamReleaseState(options?: {
  readonly upstreamRepo?: string;
  readonly token?: string | undefined;
  readonly fetchImpl?: typeof fetch;
}): Promise<{
  readonly latestStable: UpstreamReleaseRef | null;
  readonly latestNightly: UpstreamReleaseRef | null;
}>;

export function isCommitAncestor(
  commitSha: string,
  ref?: string,
  options?: { readonly cwd?: string },
): boolean;

export function isCommitSynced(
  candidateSha: string | null | undefined,
  lastSyncedSha: string,
  options?: { readonly cwd?: string },
): boolean;

export function evaluateRepoUpstreamSync(input: {
  readonly cwd?: string;
  readonly latestStable?: UpstreamReleaseRef | null;
  readonly latestNightly?: UpstreamReleaseRef | null;
  readonly upstreamMainSha?: string | null;
  readonly forceNightly?: boolean;
  readonly now: Date | string | number;
}): UpstreamSyncDecision;
