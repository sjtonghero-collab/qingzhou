import { useLocation, useRouter } from "@tanstack/react-router";
import { cn, randomUUID } from "~/lib/utils";
import { useGT, T } from "gt-react";
import { useRef, useState, useSyncExternalStore } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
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

interface PersonalTodoListProps {
  project?: { key: string; name: string };
  /** Metadata tag applied to new items without filtering the visible list (used for unified global to-dos). */
  defaultProject?: { key: string; name: string } | undefined;
  inline?: boolean;
  linkCurrentThread?: boolean;
  source?: { title: string; href: string };
}

export function PersonalTodoList({
  inline,
  project,
  defaultProject,
  linkCurrentThread,
  source,
}: PersonalTodoListProps) {
  const gt = useGT();
  const router = useRouter({ warn: false });
  const currentPathname = useLocation({
    select: (location) => location.pathname,
  });
  const scopeLabel = project ? gt("Project to-dos") : gt("Global to-dos");
  const dialogTitle = source ? gt("Save response as a to-do") : scopeLabel;
  const [open, setOpen] = useState(false);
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

  function renderRow(todo: PersonalTodo) {
    const link = normalizeTodoThreadUrl(todo.threadUrl);
    const showConversationLink = link !== null && link !== currentPathname;
    const publicHref =
      showConversationLink && router ? router.history.createHref(link) : (link ?? undefined);

    return (
      <div className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-muted/40">
        <input
          aria-label={
            todo.projectName && !project && !todo.parentId
              ? `${todo.title} ${todo.projectName}`
              : todo.title
          }
          className="mt-0.5 accent-primary"
          type="checkbox"
          checked={todo.completed}
          onChange={(event) => {
            const completed = event.currentTarget.checked;
            void update((current) => setTodoCompleted(current, todo.id, completed));
          }}
        />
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
              className={cn(
                "block w-full cursor-pointer text-left break-words hover:underline focus-visible:outline-ring",
                todo.completed && "text-muted-foreground line-through",
              )}
              onClick={() => setEditing({ id: todo.id, title: todo.title })}
            >
              {todo.title}
              {!project && !todo.parentId && todo.projectName ? (
                <span className="block text-xs text-muted-foreground">{todo.projectName}</span>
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

  const content = (
    <div className="space-y-2 text-sm">
      <form
        className="flex gap-2"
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
        <p role="alert">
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
        <p className="px-2 py-2 text-xs text-muted-foreground">
          <T>No to-dos yet</T>
        </p>
      ) : null}
      {!source ? (
        <ul className="max-h-56 space-y-1 overflow-auto">
          {rowsByParent.get(undefined)?.map((todo) => (
            <li key={todo.id}>
              {renderRow(todo)}
              {subtaskParentId === todo.id ? (
                <form
                  className="mx-2 mb-1 ml-6"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (submittingSubtaskRef.current || !subtaskTitle.trim()) return;
                    submittingSubtaskRef.current = true;
                    setSubmittingSubtask(true);
                    const child = {
                      ...addTodo(
                        randomUUID(),
                        subtaskTitle,
                        todo.projectKey,
                        todo.projectName,
                        null,
                      ),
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
                <ul className="ml-4 border-l border-border pl-1">
                  {rowsByParent.get(todo.id)?.map((child) => (
                    <li key={child.id}>{renderRow(child)}</li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );

  if (inline) {
    return (
      <details open className="px-1">
        <summary className="mb-2 cursor-pointer px-1 text-xs font-medium text-muted-foreground">
          {scopeLabel}
        </summary>
        {content}
      </details>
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
