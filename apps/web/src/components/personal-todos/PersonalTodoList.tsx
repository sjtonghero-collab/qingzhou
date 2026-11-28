import { useLocation, useRouter } from "@tanstack/react-router";
import { cn, randomUUID } from "~/lib/utils";
import { useGT, T, Var } from "gt-react";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ListPlusIcon,
  ListTodoIcon,
  MessageSquareIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";

import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  addTodo,
  listTodos,
  normalizeTodoThreadUrl,
  setTodoCompleted,
  type PersonalTodo,
} from "./personalTodos";
import {
  getEmptyPersonalTodosSnapshot,
  getPersonalTodosSnapshot,
  mutatePersonalTodos,
  refreshPersonalTodos,
  subscribePersonalTodos,
} from "./personalTodosStore";

function doNotSubscribe() {
  return () => {};
}

function TodoProgressRing({
  completed,
  total,
}: {
  readonly completed: number;
  readonly total: number;
}) {
  const ratio = total > 0 ? Math.max(0, Math.min(1, completed / total)) : 0;
  const radius = 5;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-2xs font-normal text-muted-foreground tabular-nums">
      <svg aria-hidden="true" viewBox="0 0 14 14" className="size-3.5 -rotate-90">
        <circle
          cx="7"
          cy="7"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          className="text-foreground/15"
        />
        {completed > 0 ? (
          <circle
            cx="7"
            cy="7"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            className="text-foreground/65 transition-[stroke-dashoffset] duration-200"
          />
        ) : null}
      </svg>
      <span>
        {completed}/{total}
      </span>
    </span>
  );
}

interface PersonalTodoListProps {
  project?: { key: string; name: string };
  /** Metadata tag applied to new items without filtering the visible list (used for unified global to-dos). */
  defaultProject?: { key: string; name: string } | undefined;
  inline?: boolean;
  linkCurrentThread?: boolean;
  source?: { title: string; href: string };
  /** Optional content rendered right below the inline card header (e.g. attention threads). */
  topSlot?: ReactNode;
}

export function PersonalTodoList({
  inline,
  project,
  defaultProject,
  linkCurrentThread,
  source,
  topSlot,
}: PersonalTodoListProps) {
  const gt = useGT();
  const router = useRouter({ warn: false });
  const currentPathname = useLocation({
    select: (location) => location.pathname,
  });
  const scopeLabel = project ? gt("Project to-dos") : gt("Global to-dos");
  const dialogTitle = source ? gt("Save response as a to-do") : scopeLabel;
  const [open, setOpen] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const snapshot = useSyncExternalStore(
    source ? doNotSubscribe : subscribePersonalTodos,
    source ? getEmptyPersonalTodosSnapshot : getPersonalTodosSnapshot,
    getEmptyPersonalTodosSnapshot,
  );
  const [title, setTitle] = useState(source?.title ?? "");
  const [subtaskParentId, setSubtaskParentId] = useState<string | null>(null);
  const [subtaskTitle, setSubtaskTitle] = useState("");
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
  const [localSaveFailed, setLocalSaveFailed] = useState(false);
  const [submittingTodo, setSubmittingTodo] = useState(false);
  const [submittingSubtask, setSubmittingSubtask] = useState(false);
  const submittingTodoRef = useRef(false);
  const submittingSubtaskRef = useRef(false);

  const visibleTodos = listTodos(snapshot.todos, project?.key ?? null);
  const readFailed = !source && snapshot.error === "load";
  const saveFailed = localSaveFailed || (!source && snapshot.error === "save");

  async function update(change: (current: readonly PersonalTodo[]) => readonly PersonalTodo[]) {
    setLocalSaveFailed(false);
    const ok = await mutatePersonalTodos(change);
    if (!ok) {
      setLocalSaveFailed(true);
    }
    return ok;
  }

  const rowsByParent = new Map<string | undefined, PersonalTodo[]>();
  for (const todo of visibleTodos) {
    const siblings = rowsByParent.get(todo.parentId);
    if (siblings) siblings.push(todo);
    else rowsByParent.set(todo.parentId, [todo]);
  }

  const topLevelTodos = rowsByParent.get(undefined) ?? [];
  const activeTopTodos = inline ? topLevelTodos.filter((todo) => !todo.completed) : topLevelTodos;
  const completedTopTodos = inline ? topLevelTodos.filter((todo) => todo.completed) : [];
  const totalCount = visibleTodos.length;
  const completedCount = visibleTodos.filter((todo) => todo.completed).length;

  function renderRow(todo: PersonalTodo) {
    const link = normalizeTodoThreadUrl(todo.threadUrl);
    const showConversationLink = link !== null && link !== currentPathname;
    const publicHref =
      showConversationLink && router ? router.history.createHref(link) : (link ?? undefined);
    const isCurrentProject =
      !project &&
      !todo.parentId &&
      defaultProject !== undefined &&
      todo.projectKey === defaultProject.key;

    return (
      <div className="group flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted/45">
        <label className="relative inline-flex size-4 shrink-0 cursor-pointer items-center justify-center">
          <input
            aria-label={
              todo.projectName && !project && !todo.parentId
                ? `${todo.title} ${todo.projectName}`
                : todo.title
            }
            className="peer sr-only"
            type="checkbox"
            checked={todo.completed}
            onChange={(event) => {
              const completed = event.currentTarget.checked;
              void update((current) => setTodoCompleted(current, todo.id, completed));
            }}
          />
          <span
            aria-hidden="true"
            className={cn(
              "inline-flex size-3.5 items-center justify-center rounded-full border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-inset peer-focus-visible:ring-ring",
              todo.completed
                ? "border-foreground/25 bg-foreground/12 text-muted-foreground"
                : "border-muted-foreground/65 bg-transparent group-hover:border-foreground/70",
            )}
          >
            {todo.completed ? <CheckIcon className="size-2.5" strokeWidth={2.5} /> : null}
          </span>
        </label>
        <div className="min-w-0 flex-1">
          {editing?.id === todo.id ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const next = editing.title.trim();
                if (!next) return;
                void update((current) =>
                  current.map((item) => (item.id === todo.id ? { ...item, title: next } : item)),
                ).then((ok) => {
                  if (ok) setEditing(null);
                });
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                setEditing(null);
              }}
            >
              <InputGroup>
                <InputGroupInput
                  aria-label={gt("To-do title")}
                  autoFocus
                  size="sm"
                  value={editing.title}
                  maxLength={300}
                  onChange={(event) => setEditing({ id: todo.id, title: event.target.value })}
                />
                <InputGroupAddon align="inline-end" inset="pill">
                  <Button
                    size="icon-micro"
                    type="submit"
                    variant="ghost-muted"
                    aria-label={gt("Save")}
                    disabled={!editing.title.trim()}
                  >
                    <CheckIcon aria-hidden="true" />
                  </Button>
                  <Button
                    size="icon-micro"
                    type="button"
                    variant="ghost-muted"
                    aria-label={gt("Cancel")}
                    onClick={() => setEditing(null)}
                  >
                    <XIcon aria-hidden="true" />
                  </Button>
                </InputGroupAddon>
              </InputGroup>
            </form>
          ) : (
            <button
              type="button"
              aria-label={todo.title}
              className="flex w-full cursor-pointer items-center justify-between gap-2 text-left focus-visible:outline-ring"
              onClick={() => setEditing({ id: todo.id, title: todo.title })}
            >
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-xs leading-4 group-hover:text-foreground",
                  todo.completed ? "text-muted-foreground/80 line-through" : "text-foreground/90",
                )}
              >
                {todo.title}
              </span>
              {!project && !todo.parentId && todo.projectName ? (
                <span
                  className={cn(
                    "max-w-20 shrink-0 truncate rounded px-1.5 py-0.5 text-3xs font-medium leading-none",
                    isCurrentProject ? "bg-info/15 text-info" : "bg-muted/80 text-muted-foreground",
                  )}
                >
                  {todo.projectName}
                </span>
              ) : null}
            </button>
          )}
        </div>
        {showConversationLink ? (
          <SharedTooltipTrigger
            label={gt("Open conversation")}
            render={
              <a
                className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                href={publicHref}
                aria-label={gt("Open conversation")}
                onClick={(event) => {
                  if (
                    !router ||
                    event.defaultPrevented ||
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  ) {
                    return;
                  }
                  event.preventDefault();
                  setOpen(false);
                  void router.navigate({
                    href: link,
                    ...(link.includes("#assistant-citation=")
                      ? {
                          state: (previous) => ({
                            ...previous,
                            assistantCitationActivation: randomUUID(),
                          }),
                        }
                      : {}),
                  });
                }}
              />
            }
          >
            <MessageSquareIcon className="size-3.5" aria-hidden="true" />
          </SharedTooltipTrigger>
        ) : null}
        {!todo.parentId ? (
          <Button
            size="icon-micro"
            type="button"
            variant="ghost-muted"
            aria-label={gt("Add subtask")}
            title={gt("Add subtask")}
            aria-expanded={subtaskParentId === todo.id}
            onClick={() => {
              setSubtaskTitle("");
              setSubtaskParentId(subtaskParentId === todo.id ? null : todo.id);
            }}
          >
            <PlusIcon aria-hidden="true" />
          </Button>
        ) : null}
      </div>
    );
  }

  function renderTopLevelItem(todo: PersonalTodo) {
    return (
      <li key={todo.id}>
        {renderRow(todo)}
        {subtaskParentId === todo.id ? (
          <form
            className="mx-1.5 my-1 ml-6"
            onSubmit={(event) => {
              event.preventDefault();
              if (submittingSubtaskRef.current || !subtaskTitle.trim()) return;
              submittingSubtaskRef.current = true;
              setSubmittingSubtask(true);
              const child = {
                ...addTodo(randomUUID(), subtaskTitle, todo.projectKey, todo.projectName, null),
                parentId: todo.id,
              };
              void update((current) => [...current, child])
                .then((ok) => {
                  if (ok) {
                    setSubtaskParentId(null);
                    setSubtaskTitle("");
                  }
                })
                .finally(() => {
                  submittingSubtaskRef.current = false;
                  setSubmittingSubtask(false);
                });
            }}
          >
            <InputGroup>
              <InputGroupInput
                aria-label={gt("Subtask title")}
                placeholder={gt("Subtask title")}
                size="sm"
                value={subtaskTitle}
                onChange={(event) => setSubtaskTitle(event.target.value)}
                maxLength={300}
              />
              <InputGroupAddon align="inline-end" inset="pill">
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  type="submit"
                  aria-label={gt("Add subtask")}
                  disabled={submittingSubtask || !subtaskTitle.trim()}
                >
                  <PlusIcon aria-hidden="true" />
                </Button>
              </InputGroupAddon>
            </InputGroup>
          </form>
        ) : null}
        {rowsByParent.has(todo.id) ? (
          <ul className="ml-3.5 border-l border-border/75 pl-1.5">
            {rowsByParent.get(todo.id)?.map((child) => (
              <li key={child.id}>{renderRow(child)}</li>
            ))}
          </ul>
        ) : null}
      </li>
    );
  }

  const content = (
    <div className="space-y-1.5 text-sm">
      <form
        className="flex gap-2 px-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (submittingTodoRef.current || !title.trim()) return;
          submittingTodoRef.current = true;
          setSubmittingTodo(true);
          const threadUrl = normalizeTodoThreadUrl(
            source?.href ?? (linkCurrentThread ? currentPathname : null),
          );
          const targetProject = project ?? defaultProject;
          const todo = addTodo(
            randomUUID(),
            title,
            targetProject?.key ?? null,
            targetProject?.name ?? null,
            threadUrl,
          );
          void update((current) => [todo, ...current])
            .then((ok) => {
              if (ok) {
                setTitle(source?.title ?? "");
                if (source) setOpen(false);
              }
            })
            .finally(() => {
              submittingTodoRef.current = false;
              setSubmittingTodo(false);
            });
        }}
      >
        <InputGroup>
          <InputGroupInput
            aria-label={gt("To-do title")}
            size="sm"
            placeholder={gt("Add a to-do")}
            value={title}
            maxLength={300}
            onChange={(event) => setTitle(event.target.value)}
          />
          <InputGroupAddon align="inline-end" inset="pill">
            <Button
              size="icon-micro"
              type="submit"
              variant="ghost-muted"
              aria-label={gt("Add to-do")}
              title={gt("Add to-do")}
              disabled={readFailed || submittingTodo || !title.trim()}
            >
              <PlusIcon aria-hidden="true" />
            </Button>
          </InputGroupAddon>
        </InputGroup>
      </form>
      {saveFailed || readFailed ? (
        <p role="alert" className="px-2 text-xs text-destructive">
          {readFailed ? (
            <button
              type="button"
              className="cursor-pointer text-left hover:underline"
              onClick={() => {
                void refreshPersonalTodos();
              }}
            >
              <T>Could not load or save to-dos.</T>
            </button>
          ) : (
            <T>Could not load or save to-dos.</T>
          )}
        </p>
      ) : null}
      {!source && visibleTodos.length === 0 && !readFailed ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">
          <T>No to-dos yet</T>
        </p>
      ) : null}
      {!source && (activeTopTodos.length > 0 || completedTopTodos.length > 0) ? (
        <div className="max-h-60 space-y-1 overflow-auto">
          {activeTopTodos.length > 0 ? (
            <ul className="space-y-0.5">
              {activeTopTodos.map((todo) => renderTopLevelItem(todo))}
            </ul>
          ) : null}
          {completedTopTodos.length > 0 ? (
            <div className="px-1 pt-0.5">
              <button
                type="button"
                aria-expanded={showCompleted}
                className="flex w-full cursor-pointer items-center justify-between rounded-md bg-muted/40 px-2 py-1 text-2xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
                onClick={() => setShowCompleted((current) => !current)}
              >
                <span>
                  <T>
                    Completed (<Var>{completedTopTodos.length}</Var>)
                  </T>
                </span>
                {showCompleted ? (
                  <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRightIcon className="size-3.5" aria-hidden="true" />
                )}
              </button>
              {showCompleted ? (
                <ul className="mt-1 space-y-0.5">
                  {completedTopTodos.map((todo) => renderTopLevelItem(todo))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  if (inline) {
    return (
      <div className="px-0.5">
        <div className="mb-1.5 flex min-h-7 items-center justify-between gap-2 border-b border-border/50 px-1.5 pb-1.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-flex size-4.5 shrink-0 items-center justify-center rounded-md bg-muted/85 text-foreground/65"
            >
              <ListTodoIcon className="size-3" />
            </span>
            <h3 className="min-w-0 truncate text-xs font-semibold text-foreground/90 select-none">
              {scopeLabel}
            </h3>
          </span>
          {totalCount > 0 ? (
            <TodoProgressRing completed={completedCount} total={totalCount} />
          ) : null}
        </div>
        {topSlot}
        {content}
      </div>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen && !source && snapshot.error === "load") {
          void refreshPersonalTodos();
        }
      }}
    >
      {source ? (
        <PopoverTrigger
          aria-label={dialogTitle}
          title={dialogTitle}
          render={<Button size="xs" variant="ghost-muted" />}
        >
          <ListPlusIcon className="size-3.5" />
        </PopoverTrigger>
      ) : (
        <PopoverTrigger render={<Button size="sm" variant="ghost-muted" />}>
          <ListTodoIcon className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{scopeLabel}</span>
          <span className="ml-auto text-xs tabular-nums">
            {visibleTodos.filter((todo) => !todo.completed).length || null}
          </span>
          <ChevronDownIcon className="size-3 opacity-60" aria-hidden="true" />
        </PopoverTrigger>
      )}
      <PopoverPopup
        width="sm"
        align="start"
        padding="compact"
        initialFocus={source ? undefined : false}
      >
        <PopoverTitle className={source ? "mb-2" : "sr-only"}>{dialogTitle}</PopoverTitle>
        {content}
      </PopoverPopup>
    </Popover>
  );
}
