import { readDesktopPrimaryBearerToken } from "../../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary/target";

const ANTIGRAVITY_QUOTA_ENDPOINT = "/api/qingzhou/antigravity-quota";
const ANTIGRAVITY_QUOTA_REFRESH_ENDPOINT = "/api/qingzhou/antigravity-quota/refresh";

export interface AntigravityQuotaBucket {
  readonly window: string;
  readonly remainingPercent: number;
  readonly resetsAt: string | null;
}

export interface AntigravityQuotaPool {
  readonly id: string;
  readonly name: string;
  readonly buckets: readonly AntigravityQuotaBucket[];
}

export interface AntigravityQuotaEntry {
  readonly instanceId: string;
  readonly queriedAt: string;
  readonly pools: readonly AntigravityQuotaPool[];
}

export interface AntigravityQuotaSnapshot {
  readonly entries: Readonly<Record<string, AntigravityQuotaEntry>>;
  readonly loaded: boolean;
  readonly refreshingIds: ReadonlySet<string>;
  readonly errorsByInstance: Readonly<Record<string, string>>;
}

const EMPTY_SNAPSHOT: AntigravityQuotaSnapshot = {
  entries: {},
  loaded: false,
  refreshingIds: new Set(),
  errorsByInstance: {},
};

let state: AntigravityQuotaSnapshot = EMPTY_SNAPSHOT;
let inFlightCacheLoad: Promise<void> | null = null;
let generation = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function setState(next: AntigravityQuotaSnapshot) {
  state = next;
  emit();
}

function resolveRequestUrl(endpoint: string): string {
  try {
    return resolvePrimaryEnvironmentHttpUrl(endpoint);
  } catch {
    return endpoint;
  }
}

function isSameOriginBrowserPrimary(url: string): boolean {
  if (
    typeof window === "undefined" ||
    window.desktopBridge !== undefined ||
    !window.location.origin.startsWith("http")
  ) {
    return false;
  }
  try {
    return new URL(url, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

async function buildRequestInit(method: "GET" | "POST", body?: string): Promise<RequestInit> {
  const url = resolveRequestUrl(
    method === "GET" ? ANTIGRAVITY_QUOTA_ENDPOINT : ANTIGRAVITY_QUOTA_REFRESH_ENDPOINT,
  );
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }

  if (isSameOriginBrowserPrimary(url)) {
    return {
      method,
      headers,
      credentials: "include",
      cache: "no-store",
      ...(body !== undefined ? { body } : {}),
    };
  }

  const bearerToken = await readDesktopPrimaryBearerToken();
  if (bearerToken) {
    headers.authorization = `Bearer ${bearerToken}`;
  }
  return {
    method,
    headers,
    credentials: "omit",
    cache: "no-store",
    ...(body !== undefined ? { body } : {}),
  };
}

function isQuotaBucket(value: unknown): value is AntigravityQuotaBucket {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.window === "string" &&
    typeof candidate.remainingPercent === "number" &&
    (candidate.resetsAt === null || typeof candidate.resetsAt === "string")
  );
}

function isQuotaPool(value: unknown): value is AntigravityQuotaPool {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.name === "string" &&
    Array.isArray(candidate.buckets) &&
    candidate.buckets.every(isQuotaBucket)
  );
}

function isQuotaEntry(value: unknown): value is AntigravityQuotaEntry {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.instanceId === "string" &&
    typeof candidate.queriedAt === "string" &&
    Array.isArray(candidate.pools) &&
    candidate.pools.every(isQuotaPool)
  );
}

function parseEntriesPayload(payload: unknown): Record<string, AntigravityQuotaEntry> {
  if (typeof payload !== "object" || payload === null || !("entries" in payload)) {
    return {};
  }
  const rawEntries = (payload as { entries: unknown }).entries;
  if (typeof rawEntries !== "object" || rawEntries === null) {
    return {};
  }
  const parsed: Record<string, AntigravityQuotaEntry> = {};
  for (const [key, value] of Object.entries(rawEntries as Record<string, unknown>)) {
    if (isQuotaEntry(value)) {
      parsed[key] = value;
    }
  }
  return parsed;
}

function ensureCacheLoaded(): Promise<void> {
  if (state.loaded) {
    return Promise.resolve();
  }
  if (inFlightCacheLoad) {
    return inFlightCacheLoad;
  }
  const gen = generation;
  const url = resolveRequestUrl(ANTIGRAVITY_QUOTA_ENDPOINT);
  const promise = buildRequestInit("GET")
    .then((init) => fetch(url, init))
    .then(async (response) => {
      if (!response.ok) return;
      const entries = parseEntriesPayload(await response.json());
      if (gen !== generation) return;
      setState({
        ...state,
        entries: { ...entries, ...state.entries },
        loaded: true,
      });
    })
    .catch(() => {
      if (gen !== generation) return;
      setState({ ...state, loaded: true });
    })
    .finally(() => {
      if (inFlightCacheLoad === promise) {
        inFlightCacheLoad = null;
      }
    });

  inFlightCacheLoad = promise;
  return promise;
}

/**
 * Refreshes ONLY the requested single Antigravity account via official `agy /usage`.
 * Never triggers batch refreshes across accounts.
 */
export async function refreshAntigravityAccountQuota(instanceId: string): Promise<boolean> {
  if (state.refreshingIds.has(instanceId)) {
    return false;
  }
  const gen = generation;
  const nextRefreshing = new Set(state.refreshingIds);
  nextRefreshing.add(instanceId);
  const nextErrors = { ...state.errorsByInstance };
  delete nextErrors[instanceId];
  setState({
    ...state,
    refreshingIds: nextRefreshing,
    errorsByInstance: nextErrors,
  });

  try {
    const url = resolveRequestUrl(ANTIGRAVITY_QUOTA_REFRESH_ENDPOINT);
    const init = await buildRequestInit("POST", JSON.stringify({ instanceId }));
    const response = await fetch(url, init);
    const body = (await response.json().catch(() => null)) as {
      readonly entries?: unknown;
      readonly reason?: unknown;
      readonly message?: unknown;
    } | null;

    if (gen !== generation) return false;

    if (!response.ok) {
      const reason =
        typeof body?.reason === "string"
          ? body.reason
          : typeof body?.message === "string"
            ? body.message
            : `http_${response.status}`;
      const finished = new Set(state.refreshingIds);
      finished.delete(instanceId);
      setState({
        ...state,
        refreshingIds: finished,
        errorsByInstance: { ...state.errorsByInstance, [instanceId]: reason },
      });
      return false;
    }

    const entries = parseEntriesPayload(body);
    const finished = new Set(state.refreshingIds);
    finished.delete(instanceId);
    setState({
      ...state,
      loaded: true,
      entries: { ...state.entries, ...entries },
      refreshingIds: finished,
    });
    return true;
  } catch {
    if (gen !== generation) return false;
    const finished = new Set(state.refreshingIds);
    finished.delete(instanceId);
    setState({
      ...state,
      refreshingIds: finished,
      errorsByInstance: { ...state.errorsByInstance, [instanceId]: "network_error" },
    });
    return false;
  }
}

export function subscribeAntigravityQuota(onChange: () => void): () => void {
  listeners.add(onChange);
  if (!state.loaded && !inFlightCacheLoad) {
    void ensureCacheLoaded();
  }
  return () => {
    listeners.delete(onChange);
  };
}

export function getAntigravityQuotaSnapshot(): AntigravityQuotaSnapshot {
  return state;
}

export function getEmptyAntigravityQuotaSnapshot(): AntigravityQuotaSnapshot {
  return EMPTY_SNAPSHOT;
}

export function __resetAntigravityQuotaStoreForTests(): void {
  generation += 1;
  state = EMPTY_SNAPSHOT;
  inFlightCacheLoad = null;
  listeners.clear();
}
