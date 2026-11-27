import { readDesktopPrimaryBearerToken } from "../../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary/target";
import { isPersonalTodo, type PersonalTodo } from "./personalTodos";

const PERSONAL_TODOS_ENDPOINT = "/api/qingzhou/todos";

export interface PersonalTodosSnapshot {
  readonly todos: readonly PersonalTodo[];
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly error: "load" | "save" | null;
}

const EMPTY_SNAPSHOT: PersonalTodosSnapshot = {
  todos: [],
  status: "idle",
  error: null,
};

let state: PersonalTodosSnapshot = EMPTY_SNAPSHOT;
let confirmedTodos: readonly PersonalTodo[] = [];
let hasLoaded = false;
let inFlightLoad: Promise<boolean> | null = null;
let saveChain: Promise<void> = Promise.resolve();
let pendingMutationCount = 0;
let mutationVersion = 0;
let generation = 0;
const listeners = new Set<() => void>();
let removeVisibilityListener: (() => void) | null = null;

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function setState(next: PersonalTodosSnapshot) {
  state = next;
  emit();
}

function resolveRequestUrl(): string {
  try {
    return resolvePrimaryEnvironmentHttpUrl(PERSONAL_TODOS_ENDPOINT);
  } catch {
    return PERSONAL_TODOS_ENDPOINT;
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

async function buildRequestInit(method: "GET" | "PUT", body?: string): Promise<RequestInit> {
  const url = resolveRequestUrl();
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

function parseTodosPayload(payload: unknown): PersonalTodo[] {
  const rawList = Array.isArray(payload)
    ? payload
    : typeof payload === "object" && payload !== null && "todos" in payload
      ? (payload as { todos: unknown }).todos
      : null;
  if (!Array.isArray(rawList) || !rawList.every(isPersonalTodo)) {
    throw new Error("Invalid to-dos response payload");
  }
  return rawList;
}

async function fetchTodosFromServer(): Promise<PersonalTodo[]> {
  const url = resolveRequestUrl();
  const init = await buildRequestInit("GET");
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(`Failed to load to-dos (${response.status})`);
  }
  return parseTodosPayload(await response.json());
}

async function saveTodosToServer(todos: readonly PersonalTodo[]): Promise<PersonalTodo[]> {
  const url = resolveRequestUrl();
  const init = await buildRequestInit("PUT", JSON.stringify({ todos }));
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(`Failed to save to-dos (${response.status})`);
  }
  return parseTodosPayload(await response.json());
}

function ensurePersonalTodosLoaded(options?: { readonly force?: boolean }): Promise<boolean> {
  if (hasLoaded && !options?.force) {
    return Promise.resolve(true);
  }
  if (inFlightLoad) {
    return inFlightLoad;
  }

  const gen = generation;
  const loadMutationVersion = mutationVersion;
  if (!hasLoaded) {
    setState({ ...state, status: "loading", error: null });
  }

  const loadPromise = fetchTodosFromServer()
    .then((todos) => {
      if (gen !== generation || mutationVersion !== loadMutationVersion) return false;
      confirmedTodos = todos;
      hasLoaded = true;
      if (pendingMutationCount === 0) {
        setState({ todos, status: "ready", error: null });
      }
      return true;
    })
    .catch(() => {
      if (gen !== generation || mutationVersion !== loadMutationVersion) return false;
      if (!hasLoaded) {
        setState({ ...state, status: "error", error: "load" });
      }
      return false;
    })
    .finally(() => {
      if (inFlightLoad === loadPromise) {
        inFlightLoad = null;
      }
    });

  inFlightLoad = loadPromise;
  return loadPromise;
}

export function refreshPersonalTodos(): Promise<boolean> {
  return ensurePersonalTodosLoaded({ force: true });
}

export async function mutatePersonalTodos(
  updater: (current: readonly PersonalTodo[]) => readonly PersonalTodo[],
): Promise<boolean> {
  const gen = generation;
  if (!hasLoaded) {
    const loaded = await ensurePersonalTodosLoaded();
    if (!loaded || gen !== generation) {
      return false;
    }
  }

  pendingMutationCount += 1;
  mutationVersion += 1;
  const optimistic = updater(state.todos);
  setState({ todos: optimistic, status: "ready", error: null });

  const runSave = saveChain.then(async () => {
    if (gen !== generation) return false;
    const nextTodos = updater(confirmedTodos);
    try {
      const saved = await saveTodosToServer(nextTodos);
      if (gen !== generation) return false;
      confirmedTodos = saved;
      pendingMutationCount = Math.max(0, pendingMutationCount - 1);
      if (pendingMutationCount === 0) {
        setState({ todos: saved, status: "ready", error: null });
      }
      return true;
    } catch {
      if (gen !== generation) return false;
      pendingMutationCount = Math.max(0, pendingMutationCount - 1);
      setState({ todos: confirmedTodos, status: "ready", error: "save" });
      return false;
    }
  });

  saveChain = runSave.then(
    () => undefined,
    () => undefined,
  );
  return runSave;
}

function attachVisibilityRefresh() {
  if (removeVisibilityListener || typeof document === "undefined") return;
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible" && pendingMutationCount === 0) {
      void ensurePersonalTodosLoaded({ force: true });
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  removeVisibilityListener = () => {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    removeVisibilityListener = null;
  };
}

export function subscribePersonalTodos(onChange: () => void): () => void {
  listeners.add(onChange);
  attachVisibilityRefresh();
  if (!hasLoaded && !inFlightLoad) {
    void ensurePersonalTodosLoaded();
  }
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0 && removeVisibilityListener) {
      removeVisibilityListener();
    }
  };
}

export function getPersonalTodosSnapshot(): PersonalTodosSnapshot {
  return state;
}

export function getEmptyPersonalTodosSnapshot(): PersonalTodosSnapshot {
  return EMPTY_SNAPSHOT;
}

export function __resetPersonalTodosStoreForTests(): void {
  generation += 1;
  state = EMPTY_SNAPSHOT;
  confirmedTodos = [];
  hasLoaded = false;
  inFlightLoad = null;
  saveChain = Promise.resolve();
  pendingMutationCount = 0;
  mutationVersion = 0;
  if (removeVisibilityListener) {
    removeVisibilityListener();
  }
  listeners.clear();
}
