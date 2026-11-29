export interface PersonalTodo {
  id: string;
  title: string;
  projectKey: string | null;
  projectName: string | null;
  threadUrl: string | null;
  completed: boolean;
  parentId?: string;
  image?: string;
}

export const MAX_TODO_IMAGE_CHARS = 600_000;

export function isTodoImage(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_TODO_IMAGE_CHARS &&
    /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/u.test(value)
  );
}

export function isPersonalTodo(value: unknown): value is PersonalTodo {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.title === "string" &&
    (candidate.projectKey === null || typeof candidate.projectKey === "string") &&
    (candidate.projectName === null || typeof candidate.projectName === "string") &&
    (candidate.threadUrl === null || typeof candidate.threadUrl === "string") &&
    typeof candidate.completed === "boolean" &&
    (candidate.parentId === undefined || typeof candidate.parentId === "string") &&
    (candidate.image === undefined || isTodoImage(candidate.image))
  );
}

export function addTodo(
  id: string,
  title: string,
  projectKey: string | null,
  projectName: string | null,
  threadUrl: string | null,
): PersonalTodo {
  return {
    id,
    title: title.trim(),
    projectKey,
    projectName,
    threadUrl,
    completed: false,
  };
}

export function listTodos(todos: readonly PersonalTodo[], projectKey: string | null) {
  return projectKey === null ? todos : todos.filter((todo) => todo.projectKey === projectKey);
}

export function setTodoCompleted(todos: readonly PersonalTodo[], id: string, completed: boolean) {
  return todos.map((todo) => (todo.id === id ? { ...todo, completed } : todo));
}

export function moveTodo(
  todos: readonly PersonalTodo[],
  id: string,
  targetId: string,
  position: "before" | "after",
) {
  if (id === targetId) return todos;
  const moving = todos.find((todo) => todo.id === id);
  if (!moving) return todos;
  const rest = todos.filter((todo) => todo.id !== id);
  const targetIndex = rest.findIndex((todo) => todo.id === targetId);
  if (targetIndex < 0) return todos;
  const insertAt = position === "before" ? targetIndex : targetIndex + 1;
  return [...rest.slice(0, insertAt), moving, ...rest.slice(insertAt)];
}

export function normalizeTodoThreadUrl(raw: string | null): string | null {
  if (!raw) return null;
  const normalized = raw.startsWith("#/") ? raw.slice(1) : raw;
  if (!normalized.startsWith("/") || normalized.startsWith("//")) return null;
  return normalized;
}
