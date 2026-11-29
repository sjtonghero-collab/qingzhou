import { useLocation } from "@tanstack/react-router";
import { compressImageForStash } from "~/lib/imageCompression";
import { cn, randomUUID } from "~/lib/utils";
import { useGT, T, Var } from "gt-react";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GripVerticalIcon,
  ListTodoIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";

import { COMPOSER_TODO_DRAG_TYPE, formatPersonalTodoDragText } from "../chat/composerMentionDrag";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import {
  addTodo,
  isTodoImage,
  listTodos,
  MAX_TODO_IMAGE_CHARS,
  moveTodo,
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

interface PersonalTodoListProps {
  project?: { key: string; name: string };
  /** Metadata tag applied to new items without filtering the visible list (used for unified global to-dos). */
  defaultProject?: { key: string; name: string } | undefined;
  inline?: boolean;
  linkCurrentThread?: boolean;
  /** Optional content rendered right below the inline card header (e.g. attention threads). */
  topSlot?: ReactNode;
}

export function PersonalTodoList({
  inline,
  project,
  defaultProject,
  linkCurrentThread,
  topSlot,
}: PersonalTodoListProps) {
  const gt = useGT();
  const currentPathname = useLocation({
    select: (location) => location.pathname,
  });
  const scopeLabel = project ? gt("Project to-dos") : gt("Global to-dos");
  const [open, setOpen] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const snapshot = useSyncExternalStore(
    subscribePersonalTodos,
    getPersonalTodosSnapshot,
    getEmptyPersonalTodosSnapshot,
  );
  const [title, setTitle] = useState("");
  const [image, setImage] = useState<string>();
  const [readingImage, setReadingImage] = useState(false);
  const readingImageRef = useRef(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [subtaskParentId, setSubtaskParentId] = useState<string | null>(null);
  const [subtaskTitle, setSubtaskTitle] = useState("");
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
  const [localSaveFailed, setLocalSaveFailed] = useState(false);
  const [submittingTodo, setSubmittingTodo] = useState(false);
  const [submittingSubtask, setSubmittingSubtask] = useState(false);
  const submittingTodoRef = useRef(false);
  const submittingSubtaskRef = useRef(false);
  const draggingTodoRef = useRef<PersonalTodo | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    id: string;
    position: "before" | "after";
  } | null>(null);
  const [completingIds, setCompletingIds] = useState<ReadonlySet<string>>(() => new Set());
  const completionTimers = useRef(new Map<string, number>());

  const visibleTodos = listTodos(snapshot.todos, project?.key ?? null);
  const readFailed = snapshot.error === "load";
  const saveFailed = localSaveFailed || snapshot.error === "save";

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
  const remainingCount = visibleTodos.filter((todo) => !todo.completed).length;

  function canReorderOnto(dragging: PersonalTodo, target: PersonalTodo) {
    return (
      dragging.id !== target.id &&
      dragging.parentId === target.parentId &&
      dragging.completed === target.completed
    );
  }

  function toggleCompleted(todo: PersonalTodo, completed: boolean) {
    const pending = completionTimers.current.get(todo.id);
    function clearCompletion() {
      completionTimers.current.delete(todo.id);
      setCompletingIds((current) => {
        const next = new Set(current);
        next.delete(todo.id);
        return next;
      });
    }

    if (!completed) {
      if (pending !== undefined) {
        window.clearTimeout(pending);
        clearCompletion();
      }
      if (todo.completed) void update((current) => setTodoCompleted(current, todo.id, false));
      return;
    }
    if (pending !== undefined) return;
    // Let the check and strike-through land before the row moves into "Completed".
    setCompletingIds((current) => new Set(current).add(todo.id));
    completionTimers.current.set(
      todo.id,
      window.setTimeout(() => {
        clearCompletion();
        void update((current) => setTodoCompleted(current, todo.id, true));
      }, 320),
    );
  }

  function renderRow(todo: PersonalTodo) {
    const isEditingRow = editing?.id === todo.id;
    const showSortHandle =
      !isEditingRow &&
      rowsByParent
        .get(todo.parentId)
        ?.some((sibling) => editing?.id !== sibling.id && canReorderOnto(todo, sibling));
    const isCompleting = completingIds.has(todo.id);
    const checked = todo.completed || isCompleting;
    const dropPosition = dropTarget?.id === todo.id ? dropTarget.position : null;
    const incompleteSubtasks = !todo.parentId
      ? (rowsByParent.get(todo.id) ?? []).filter((child) => !child.completed)
      : [];
    const dragText = formatPersonalTodoDragText(todo, incompleteSubtasks);

    return (
      <div
        draggable={!isEditingRow && dragText.length > 0}
        onDragStart={(event) => {
          if (isEditingRow || dragText.length === 0) {
            event.preventDefault();
            return;
          }
          event.dataTransfer.effectAllowed = "copy";
          event.dataTransfer.setData(COMPOSER_TODO_DRAG_TYPE, dragText);
          event.dataTransfer.setData("text/plain", dragText);
        }}
        onDragEnd={() => {
          draggingTodoRef.current = null;
          setDropTarget(null);
        }}
        onDragOver={(event) => {
          const dragging = draggingTodoRef.current;
          if (isEditingRow || !dragging || !canReorderOnto(dragging, todo)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const rect = event.currentTarget.getBoundingClientRect();
          const position = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
          if (dropTarget?.id !== todo.id || dropTarget.position !== position) {
            setDropTarget({ id: todo.id, position });
          }
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          if (dropTarget?.id === todo.id) setDropTarget(null);
        }}
        onDrop={(event) => {
          const dragging = draggingTodoRef.current;
          const rect = event.currentTarget.getBoundingClientRect();
          const position = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
          draggingTodoRef.current = null;
          setDropTarget(null);
          if (isEditingRow || !dragging || !canReorderOnto(dragging, todo)) return;
          event.preventDefault();
          void update((current) => moveTodo(current, dragging.id, todo.id, position));
        }}
        className={cn(
          "group flex items-center gap-1.5 rounded-md px-1 py-1 transition-opacity duration-300 hover:bg-muted/45",
          !isEditingRow && dragText.length > 0 && "cursor-grab active:cursor-grabbing",
          isCompleting && "opacity-55",
          dropPosition &&
            "relative before:pointer-events-none before:absolute before:inset-x-1 before:h-0.5 before:rounded-full before:bg-primary",
          dropPosition === "before" && "before:-top-px",
          dropPosition === "after" && "before:-bottom-px",
        )}
      >
        {showSortHandle ? (
          <span
            aria-hidden="true"
            data-todo-sort-handle
            draggable
            onDragStart={(event) => {
              event.stopPropagation();
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("application/x-qingzhou-todo-sort", todo.id);
              draggingTodoRef.current = todo;
            }}
            className="inline-flex size-3 shrink-0 cursor-grab text-muted-foreground/45 transition-colors hover:text-muted-foreground active:cursor-grabbing"
          >
            <GripVerticalIcon className="pointer-events-none size-3" />
          </span>
        ) : (
          <span aria-hidden="true" className="size-3 shrink-0" />
        )}
        <label className="relative inline-flex size-4 shrink-0 cursor-pointer items-center justify-center">
          <input
            aria-label={todo.title}
            className="peer sr-only"
            type="checkbox"
            checked={checked}
            onChange={(event) => toggleCompleted(todo, event.currentTarget.checked)}
          />
          <span
            aria-hidden="true"
            className={cn(
              "inline-flex size-3.5 items-center justify-center rounded-full border transition-colors duration-200 peer-focus-visible:ring-2 peer-focus-visible:ring-inset peer-focus-visible:ring-ring",
              isCompleting
                ? "border-success bg-success text-white"
                : todo.completed
                  ? "border-foreground/25 bg-foreground/12 text-muted-foreground"
                  : "border-muted-foreground/65 bg-transparent group-hover:border-foreground/70",
            )}
          >
            <CheckIcon
              className={cn(
                "size-2.5 transition-[transform,opacity] duration-200",
                checked ? "scale-100 opacity-100" : "scale-50 opacity-0",
              )}
              strokeWidth={2.5}
            />
          </span>
        </label>
        <div className="min-w-0 flex-1">
          {isEditingRow ? (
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
              className="flex w-full cursor-pointer flex-col items-start gap-1 text-left focus-visible:outline-ring"
              onClick={() => setEditing({ id: todo.id, title: todo.title })}
            >
              <span
                className={cn(
                  "min-w-0 max-w-full [overflow-wrap:anywhere] text-xs leading-4 transition-colors group-hover:text-foreground",
                  checked ? "text-muted-foreground/80 line-through" : "text-foreground/90",
                )}
              >
                {todo.title}
              </span>
              {todo.image ? (
                <img
                  src={todo.image}
                  alt={gt("Image")}
                  loading="lazy"
                  className="max-h-32 max-w-full rounded object-contain"
                />
              ) : null}
            </button>
          )}
        </div>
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
          if (submittingTodoRef.current || readingImageRef.current || (!title.trim() && !image)) {
            return;
          }
          submittingTodoRef.current = true;
          setSubmittingTodo(true);
          const threadUrl = normalizeTodoThreadUrl(linkCurrentThread ? currentPathname : null);
          const targetProject = project ?? defaultProject;
          const todo = addTodo(
            randomUUID(),
            title.trim() || gt("Image"),
            targetProject?.key ?? null,
            targetProject?.name ?? null,
            threadUrl,
          );
          void update((current) => [image ? { ...todo, image } : todo, ...current])
            .then((ok) => {
              if (ok) {
                setTitle("");
                setImage(undefined);
                setImageFailed(false);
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
            onPaste={(event) => {
              const file = Array.from(event.clipboardData.files).find((entry) =>
                entry.type.startsWith("image/"),
              );
              if (!file) return;
              event.preventDefault();
              if (readingImageRef.current || submittingTodoRef.current) return;
              readingImageRef.current = true;
              setReadingImage(true);
              setImageFailed(false);
              void compressImageForStash(file, MAX_TODO_IMAGE_CHARS)
                .then((result) => {
                  if (result.ok && isTodoImage(result.image.dataUrl)) {
                    setImage(result.image.dataUrl);
                  } else {
                    setImageFailed(true);
                  }
                })
                .finally(() => {
                  readingImageRef.current = false;
                  setReadingImage(false);
                });
            }}
          />
          <InputGroupAddon align="inline-end" inset="pill">
            <Button
              size="icon-micro"
              type="submit"
              variant="ghost-muted"
              aria-label={gt("Add to-do")}
              title={gt("Add to-do")}
              disabled={readFailed || submittingTodo || readingImage || (!title.trim() && !image)}
            >
              <PlusIcon aria-hidden="true" />
            </Button>
          </InputGroupAddon>
        </InputGroup>
      </form>
      {image ? (
        <div className="flex items-start gap-1 px-2">
          <img
            src={image}
            alt={gt("Image")}
            className="max-h-24 max-w-full rounded object-contain"
          />
          <Button
            size="icon-micro"
            type="button"
            variant="ghost-muted"
            aria-label={gt("Remove image")}
            disabled={submittingTodo}
            onClick={() => setImage(undefined)}
          >
            <XIcon aria-hidden="true" />
          </Button>
        </div>
      ) : null}
      {imageFailed ? (
        <p role="alert" className="px-2 text-xs text-destructive">
          {gt("Could not paste this image.")}
        </p>
      ) : null}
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
      {visibleTodos.length === 0 && !readFailed ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">
          <T>No to-dos yet</T>
        </p>
      ) : null}
      {activeTopTodos.length > 0 || completedTopTodos.length > 0 ? (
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
          {visibleTodos.length > 0 ? (
            <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
              {gt("{count} to do", { count: remainingCount })}
            </span>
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
        if (nextOpen && snapshot.error === "load") {
          void refreshPersonalTodos();
        }
      }}
    >
      <PopoverTrigger render={<Button size="sm" variant="ghost-muted" />}>
        <ListTodoIcon className="size-4 shrink-0" aria-hidden="true" />
        <span className="truncate">{scopeLabel}</span>
        <span className="ml-auto text-xs tabular-nums">
          {visibleTodos.filter((todo) => !todo.completed).length || null}
        </span>
        <ChevronDownIcon className="size-3 opacity-60" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverPopup width="sm" align="start" padding="compact" initialFocus={false}>
        <PopoverTitle className="sr-only">{scopeLabel}</PopoverTitle>
        {content}
      </PopoverPopup>
    </Popover>
  );
}
