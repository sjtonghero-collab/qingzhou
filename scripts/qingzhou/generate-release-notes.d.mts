export function cleanCommitSubject(subject: string): string;

export function extractExplicitCommitBullets(body: string): string[] | null;

export interface QingzhouReleaseNotesInput {
  readonly version: string;
  readonly commitSha: string;
  readonly syncReason: string;
  readonly previousTag?: string | null;
  readonly customItems: readonly string[];
  readonly customFullCommits: readonly string[];
  readonly upstreamRepo: string;
  readonly prevUpstreamTag?: string | null;
  readonly currUpstreamTag?: string | null;
  readonly currUpstreamSha?: string | null;
  readonly upstreamItems: readonly string[];
  readonly upstreamCompareUrl?: string | null;
}

export function formatQingzhouReleaseNotes(input: QingzhouReleaseNotesInput): string;
