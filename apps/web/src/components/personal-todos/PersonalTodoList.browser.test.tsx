import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../../test/render";
import { COMPOSER_TODO_DRAG_TYPE } from "../chat/composerMentionDrag";
import { PersonalTodoList } from "./PersonalTodoList";
import { type PersonalTodo } from "./personalTodos";
import { __resetPersonalTodosStoreForTests, refreshPersonalTodos } from "./personalTodosStore";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function installTodosApiMock(initialTodos: PersonalTodo[] = []) {
  __resetPersonalTodosStoreForTests();
  let serverTodos: PersonalTodo[] = initialTodos.map((todo) => ({ ...todo }));
  let remainingGetFailures = 0;
  let failNextPut = false;
  let deferredNextGet: ReturnType<typeof createDeferred<Response>> | null = null;
  let deferredNextPut: ReturnType<typeof createDeferred<void>> | null = null;
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const pathname = new URL(url, window.location.origin).pathname;

    if (pathname !== "/api/qingzhou/todos") {
      return new Response("Not Found", { status: 404 });
    }

    if (method === "GET") {
      requests.push({ method, url });
      if (deferredNextGet) {
        const pending = deferredNextGet;
        deferredNextGet = null;
        return pending.promise;
      }
      if (remainingGetFailures > 0) {
        remainingGetFailures -= 1;
        return new Response("Internal Server Error", { status: 500 });
      }
      return Response.json({ todos: serverTodos });
    }

    if (method === "PUT") {
      const parsed = init?.body
        ? (JSON.parse(String(init.body)) as { todos: PersonalTodo[] })
        : null;
      requests.push({ method, url, body: parsed });
      if (deferredNextPut) {
        const pending = deferredNextPut;
        deferredNextPut = null;
        await pending.promise;
      }
      if (failNextPut) {
        failNextPut = false;
        return new Response("Internal Server Error", { status: 500 });
      }
      serverTodos = parsed?.todos ?? [];
      return Response.json({ todos: serverTodos });
    }

    return new Response("Method Not Allowed", { status: 405 });
  });

  vi.stubGlobal("fetch", fetchMock);

  return {
    fetchMock,
    requests,
    getServerTodos: () => serverTodos,
    failNextGets: (count = 1) => {
      remainingGetFailures = count;
    },
    failNextPutOnce: () => {
      failNextPut = true;
    },
    deferNextGet: () => {
      deferredNextGet = createDeferred<Response>();
      return deferredNextGet;
    },
    deferNextPut: () => {
      deferredNextPut = createDeferred<void>();
      return deferredNextPut;
    },
    [Symbol.dispose]() {
      __resetPersonalTodosStoreForTests();
      vi.unstubAllGlobals();
    },
  };
}

it("loads persisted todos from /api/qingzhou/todos and persists changes across reload", async () => {
  using api = installTodosApiMock([
    {
      id: "seed-1",
      title: "Persisted from server",
      projectKey: "local:ledger",
      projectName: "Ledger",
      threadUrl: "/local/thread-1",
      completed: false,
    },
  ]);

  await using screen = await render(
    <PersonalTodoList inline project={{ key: "local:ledger", name: "Ledger" }} />,
  );

  await expect
    .element(screen.getByRole("checkbox", { name: "Persisted from server" }))
    .toBeVisible();
  await screen.getByRole("textbox", { name: "To-do title" }).fill("Second persisted task");
  await screen.getByRole("button", { name: "Add to-do", exact: true }).click();
  await expect
    .element(screen.getByRole("checkbox", { name: "Second persisted task" }))
    .toBeVisible();

  await vi.waitFor(() => {
    expect(api.getServerTodos().map((todo) => todo.title)).toEqual([
      "Second persisted task",
      "Persisted from server",
    ]);
  });

  await screen.unmount();
  __resetPersonalTodosStoreForTests();

  await using reloaded = await render(
    <PersonalTodoList inline project={{ key: "local:ledger", name: "Ledger" }} />,
  );
  await expect
    .element(reloaded.getByRole("checkbox", { name: "Second persisted task" }))
    .toBeVisible();
  await expect
    .element(reloaded.getByRole("checkbox", { name: "Persisted from server" }))
    .toBeVisible();
});

it("shows a project task in both lists and shares its completed state", async () => {
  using _api = installTodosApiMock();

  await using screen = await render(
    <>
      <PersonalTodoList />
      <PersonalTodoList project={{ key: "local:ledger", name: "Ledger" }} />
      <PersonalTodoList project={{ key: "other:ledger", name: "Other" }} />
    </>,
  );

  await expect.element(screen.getByRole("button", { name: "Global to-dos" })).toBeVisible();

  await screen
    .getByRole("button", { name: /Project to-dos/ })
    .first()
    .click();
  await page.getByRole("textbox", { name: "To-do title" }).fill("Verify old ledger");
  await page.getByRole("button", { name: "Add to-do" }).click();
  await expect.element(page.getByRole("checkbox", { name: "Verify old ledger" })).not.toBeChecked();
  await userEvent.keyboard("{Escape}");

  await screen.getByRole("button", { name: /Global to-dos/ }).click();
  await expect.element(page.getByText("Ledger", { exact: true })).not.toBeInTheDocument();
  await page
    .getByRole("dialog", { name: "Global to-dos" })
    .getByRole("checkbox", { name: /Verify old ledger/ })
    .click();
  await userEvent.keyboard("{Escape}");

  await screen
    .getByRole("button", { name: /Project to-dos/ })
    .first()
    .click();
  await expect.element(page.getByRole("checkbox", { name: "Verify old ledger" })).toBeChecked();
  await userEvent.keyboard("{Escape}");

  await screen
    .getByRole("button", { name: /Project to-dos/ })
    .last()
    .click();
  await expect.element(page.getByText("No to-dos yet")).toBeVisible();
});

it("starts expanded in project details, supports subtasks, and edits inline on title or blank space", async () => {
  using _api = installTodosApiMock();

  await using screen = await render(
    <>
      <PersonalTodoList />
      <PersonalTodoList inline project={{ key: "local:ledger", name: "Ledger" }} />
    </>,
  );

  await screen.getByRole("textbox", { name: "To-do title" }).fill("Verify upgrade");
  await screen.getByRole("button", { name: "Add to-do", exact: true }).click();
  const parent = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("checkbox", { name: "Verify upgrade" }) });
  await parent.getByRole("button", { name: "Add subtask" }).click();
  await parent.getByRole("textbox").fill("Import old data");
  await userEvent.keyboard("{Enter}");
  await expect.element(parent.getByRole("checkbox", { name: "Import old data" })).toBeVisible();

  await screen.getByRole("button", { name: /Global to-dos/ }).click();
  const global = page.getByRole("dialog", { name: "Global to-dos" });
  await global.getByRole("checkbox", { name: "Import old data" }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(parent.getByRole("checkbox", { name: "Import old data" })).toBeChecked();
  await expect.element(parent.getByRole("checkbox", { name: "Verify upgrade" })).not.toBeChecked();

  const subtaskButton = parent.getByRole("button", { name: "Import old data", exact: true });
  const rect = (await subtaskButton.element()).getBoundingClientRect();
  await userEvent.click(subtaskButton, {
    position: { x: Math.max(4, Math.floor(rect.width - 8)), y: Math.floor(rect.height / 2) },
  });
  await parent.getByRole("textbox").fill("Import archived data");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(parent.getByRole("checkbox", { name: "Import archived data" }))
    .toBeChecked();

  await parent.getByRole("button", { name: "Verify upgrade", exact: true }).click();
  await parent.getByRole("textbox").fill("Discard this edit");
  await userEvent.keyboard("{Escape}");
  await expect
    .element(parent.getByRole("button", { name: "Verify upgrade", exact: true }))
    .toBeVisible();

  await screen.getByRole("button", { name: /Global to-dos/ }).click();
  await expect
    .element(global.getByRole("checkbox", { name: "Import archived data" }))
    .toBeChecked();
});

it("hides project badge and conversation link while keeping drag-to-chat payload with incomplete subtasks", async () => {
  using _api = installTodosApiMock([
    {
      id: "parent-1",
      title: "Reconcile monthly ledger",
      projectKey: "local:ledger",
      projectName: "Ledger",
      threadUrl: "/local/thread-2",
      completed: false,
    },
    {
      id: "child-open",
      parentId: "parent-1",
      title: "Check November returns",
      projectKey: "local:ledger",
      projectName: "Ledger",
      threadUrl: null,
      completed: false,
    },
    {
      id: "child-done",
      parentId: "parent-1",
      title: "Already verified freight",
      projectKey: "local:ledger",
      projectName: "Ledger",
      threadUrl: null,
      completed: true,
    },
  ]);

  await using _screen = await render(<PersonalTodoList inline />, { router: "/local/thread-1" });

  const parentRow = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("checkbox", { name: "Reconcile monthly ledger" }) })
    .first();

  await expect.element(parentRow).toBeVisible();
  await expect
    .element(parentRow.getByRole("link", { name: "Open conversation" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText("Ledger", { exact: true })).not.toBeInTheDocument();

  const draggableRow = (await parentRow.element()).querySelector(
    '[draggable="true"]',
  ) as HTMLElement;
  expect(draggableRow).not.toBeNull();

  const dataTransfer = new DataTransfer();
  draggableRow.dispatchEvent(
    new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }),
  );
  expect(dataTransfer.getData(COMPOSER_TODO_DRAG_TYPE)).toBe(
    "Reconcile monthly ledger\n- Check November returns",
  );
  expect(dataTransfer.getData("text/plain")).toBe(
    "Reconcile monthly ledger\n- Check November returns",
  );
});

it("saves the order when a row is dragged onto a sibling and provides a composer payload", async () => {
  const todos = ["First", "Second"].map((title) => ({
    id: title,
    title,
    projectKey: null,
    projectName: null,
    threadUrl: null,
    completed: false,
  }));
  using api = installTodosApiMock([
    ...todos,
    { ...todos[0]!, id: "child", title: "Only child", parentId: "First" },
  ]);
  await using screen = await render(<PersonalTodoList inline />);
  const first = await screen.getByRole("checkbox", { name: "First" }).element();
  const second = await screen.getByRole("checkbox", { name: "Second" }).element();
  const target = first.closest('[draggable="true"]')!;
  const source = second.closest('[draggable="true"]')!;
  const dataTransfer = new DataTransfer();
  const clientY = Math.ceil(target.getBoundingClientRect().top);

  for (const [element, event] of [
    [source, "dragstart"],
    [target, "dragover"],
    [target, "drop"],
  ] as const) {
    element.dispatchEvent(
      new DragEvent(event, { bubbles: true, cancelable: true, dataTransfer, clientY }),
    );
  }
  expect(dataTransfer.getData(COMPOSER_TODO_DRAG_TYPE)).toBe("Second");
  await vi.waitFor(() =>
    expect(api.getServerTodos().map((todo) => todo.id)).toEqual(["Second", "First", "child"]),
  );
});

it("cancels deferred completion when the user unchecks during the animation", async () => {
  using api = installTodosApiMock([
    {
      id: "pending",
      title: "Pending task",
      projectKey: null,
      projectName: null,
      threadUrl: null,
      completed: false,
    },
  ]);
  await using screen = await render(<PersonalTodoList inline />);
  const checkbox = (await screen
    .getByRole("checkbox", { name: "Pending task" })
    .element()) as HTMLInputElement;
  await expect.element(screen.getByText("1 to do", { exact: true })).toBeVisible();

  using _timers = fakeTimers();
  await act(() => checkbox.click());
  expect(checkbox.checked).toBe(true);
  await act(() => checkbox.click());
  await act(() => vi.advanceTimersByTimeAsync(320));
  expect(checkbox.checked).toBe(false);
  expect(api.requests.filter((request) => request.method === "PUT")).toEqual([]);
});

it("rolls back optimistic update and alerts when saving to /api/qingzhou/todos fails", async () => {
  using api = installTodosApiMock([
    {
      id: "rollback-1",
      title: "Keep consistent",
      projectKey: "local:ledger",
      projectName: "Ledger",
      threadUrl: null,
      completed: false,
    },
  ]);

  await using screen = await render(
    <PersonalTodoList inline project={{ key: "local:ledger", name: "Ledger" }} />,
  );

  const checkbox = screen.getByRole("checkbox", { name: "Keep consistent" });
  await expect.element(checkbox).not.toBeChecked();

  api.failNextPutOnce();
  await checkbox.click();

  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Could not load or save to-dos.");
  await expect.element(checkbox).not.toBeChecked();
});

it("ignores a stale GET response that resolves after a newer PUT completes", async () => {
  const initialTodo: PersonalTodo = {
    id: "seed-stale",
    title: "Initial server task",
    projectKey: "local:ledger",
    projectName: "Ledger",
    threadUrl: null,
    completed: false,
  };
  using api = installTodosApiMock([initialTodo]);

  await using screen = await render(
    <PersonalTodoList inline project={{ key: "local:ledger", name: "Ledger" }} />,
  );
  await expect.element(screen.getByRole("checkbox", { name: "Initial server task" })).toBeVisible();

  const staleGet = api.deferNextGet();
  const refreshPromise = refreshPersonalTodos();

  await screen.getByRole("textbox", { name: "To-do title" }).fill("Saved during refresh");
  await screen.getByRole("button", { name: "Add to-do", exact: true }).click();
  await expect
    .element(screen.getByRole("checkbox", { name: "Saved during refresh" }))
    .toBeVisible();
  await vi.waitFor(() => {
    expect(api.getServerTodos().map((todo) => todo.title)).toEqual([
      "Saved during refresh",
      "Initial server task",
    ]);
  });

  staleGet.resolve(Response.json({ todos: [initialTodo] }));
  expect(await refreshPromise).toBe(false);

  await expect
    .element(screen.getByRole("checkbox", { name: "Saved during refresh" }))
    .toBeVisible();
  await expect.element(screen.getByRole("checkbox", { name: "Initial server task" })).toBeVisible();
});

it("blocks PUT when initial GET fails and recovers on reopening the popover", async () => {
  using api = installTodosApiMock([
    {
      id: "recovered-1",
      title: "Recovered from server",
      projectKey: "local:ledger",
      projectName: "Ledger",
      threadUrl: null,
      completed: false,
    },
  ]);
  api.failNextGets(2);

  await using screen = await render(
    <PersonalTodoList project={{ key: "local:ledger", name: "Ledger" }} />,
  );

  await screen.getByRole("button", { name: /Project to-dos/ }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Could not load or save to-dos.");
  await expect.element(page.getByRole("button", { name: "Add to-do" })).toBeDisabled();
  expect(api.requests.filter((request) => request.method === "PUT")).toHaveLength(0);

  await userEvent.keyboard("{Escape}");
  await screen.getByRole("button", { name: /Project to-dos/ }).click();
  await expect.element(page.getByRole("checkbox", { name: "Recovered from server" })).toBeVisible();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();

  await page.getByRole("textbox", { name: "To-do title" }).fill("Added after recovery");
  await page.getByRole("button", { name: "Add to-do" }).click();
  await vi.waitFor(() => {
    expect(api.getServerTodos().map((todo) => todo.title)).toEqual([
      "Added after recovery",
      "Recovered from server",
    ]);
  });
});

it("prevents duplicate todos when submitting twice while a PUT is in flight", async () => {
  using api = installTodosApiMock();

  await using screen = await render(
    <PersonalTodoList inline project={{ key: "local:ledger", name: "Ledger" }} />,
  );
  await expect.element(screen.getByText("No to-dos yet")).toBeVisible();

  const pendingPut = api.deferNextPut();
  const input = screen.getByRole("textbox", { name: "To-do title" });
  await input.fill("Submit once only");

  const form = (await input.element()).closest("form")!;
  form.requestSubmit();
  form.requestSubmit();

  await vi.waitFor(() => {
    expect(api.requests.filter((request) => request.method === "PUT")).toHaveLength(1);
  });
  pendingPut.resolve();

  await vi.waitFor(() => {
    expect(api.getServerTodos()).toHaveLength(1);
  });
  expect(api.getServerTodos()[0]?.title).toBe("Submit once only");
  expect(api.requests.filter((request) => request.method === "PUT")).toHaveLength(1);
});

it("shows all global todos inline while tagging new items with defaultProject", async () => {
  using api = installTodosApiMock([
    {
      id: "other-project-todo",
      title: "Other project task",
      projectKey: "local:other",
      projectName: "Other",
      threadUrl: "/local/thread-other",
      completed: false,
    },
  ]);

  await using screen = await render(
    <PersonalTodoList
      inline
      defaultProject={{ key: "local:ledger", name: "Ledger" }}
      linkCurrentThread
    />,
    { router: "/local/thread-current" },
  );

  await expect.element(screen.getByRole("checkbox", { name: /Other project task/ })).toBeVisible();
  await screen.getByRole("textbox", { name: "To-do title" }).fill("Tagged global task");
  await screen.getByRole("button", { name: "Add to-do", exact: true }).click();

  await vi.waitFor(() => {
    expect(api.getServerTodos()).toHaveLength(2);
  });
  expect(api.getServerTodos()[0]).toMatchObject({
    title: "Tagged global task",
    projectKey: "local:ledger",
    projectName: "Ledger",
    threadUrl: "/local/thread-current",
  });
});

it("auto-collapses completed top-level todos in inline mode and expands them on click", async () => {
  using _api = installTodosApiMock([
    {
      id: "active-1",
      title: "Open task",
      projectKey: "local:ledger",
      projectName: "Ledger",
      threadUrl: null,
      completed: false,
    },
    {
      id: "done-1",
      title: "Finished task",
      projectKey: "local:ledger",
      projectName: "Ledger",
      threadUrl: null,
      completed: true,
    },
    {
      id: "pending-child",
      parentId: "done-1",
      title: "Pending subtask",
      projectKey: "local:ledger",
      projectName: "Ledger",
      threadUrl: null,
      completed: false,
    },
  ]);

  await using screen = await render(
    <PersonalTodoList inline defaultProject={{ key: "local:ledger", name: "Ledger" }} />,
  );

  await expect.element(screen.getByRole("checkbox", { name: /Open task/ })).toBeVisible();
  await expect
    .element(screen.getByRole("checkbox", { name: /Finished task/ }))
    .not.toBeInTheDocument();

  const toggle = screen.getByRole("button", { name: /Completed \(1\)/ });
  await expect.element(toggle).toBeVisible();
  await expect.element(screen.getByText("1 to do", { exact: true })).toBeVisible();
  await toggle.click();

  await expect.element(screen.getByRole("checkbox", { name: /Finished task/ })).toBeChecked();
  await expect.element(screen.getByText("2 to do", { exact: true })).toBeVisible();
});

it("pastes an image-only to-do and restores the attachment from the server", async () => {
  using api = installTodosApiMock();
  await using screen = await render(<PersonalTodoList inline />);
  const input = screen.getByRole("textbox", { name: "To-do title" });
  const image =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRysAAAAASUVORK5CYII=";
  const bytes = Uint8Array.from(atob(image.split(",")[1]!), (byte) => byte.charCodeAt(0));
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([bytes], "paste.png", { type: "image/png" }));
  input.element().dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData }));

  await expect.element(screen.getByRole("img", { name: "Image" })).toBeVisible();
  await screen.getByRole("button", { name: "Add to-do", exact: true }).click();
  await vi.waitFor(() => expect(api.getServerTodos()[0]?.image).toBe(image));
  expect(await refreshPersonalTodos()).toBe(true);
  await expect.element(screen.getByRole("img", { name: "Image" })).toBeVisible();
});
