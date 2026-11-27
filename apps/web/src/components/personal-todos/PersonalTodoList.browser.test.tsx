import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { PersonalTodoList } from "./PersonalTodoList";
import { type PersonalTodo } from "./personalTodos";
import { __resetPersonalTodosStoreForTests } from "./personalTodosStore";

function installTodosApiMock(initialTodos: PersonalTodo[] = []) {
  __resetPersonalTodosStoreForTests();
  let serverTodos: PersonalTodo[] = initialTodos.map((todo) => ({ ...todo }));
  let failNextPut = false;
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
      return Response.json({ todos: serverTodos });
    }

    if (method === "PUT") {
      const parsed = init?.body
        ? (JSON.parse(String(init.body)) as { todos: PersonalTodo[] })
        : null;
      requests.push({ method, url, body: parsed });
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
    failNextPutOnce: () => {
      failNextPut = true;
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
  await expect.element(page.getByText("Ledger", { exact: true })).toBeVisible();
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

it("hides conversation link on the current thread and navigates to the source conversation from another thread", async () => {
  using _api = installTodosApiMock([
    {
      id: "source-1",
      title: "Follow up on thread one",
      projectKey: "local:ledger",
      projectName: "Ledger",
      threadUrl: "/local/thread-1",
      completed: false,
    },
    {
      id: "source-2",
      title: "Follow up on thread two",
      projectKey: "local:ledger",
      projectName: "Ledger",
      threadUrl: "/local/thread-2",
      completed: false,
    },
  ]);

  await using screen = await render(
    <PersonalTodoList inline project={{ key: "local:ledger", name: "Ledger" }} />,
    { router: "/local/thread-1" },
  );

  const threadOneRow = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("checkbox", { name: "Follow up on thread one" }) });
  const threadTwoRow = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("checkbox", { name: "Follow up on thread two" }) });

  await expect.element(threadOneRow).toBeVisible();
  await expect
    .element(threadOneRow.getByRole("link", { name: "Open conversation" }))
    .not.toBeInTheDocument();
  await expect.element(threadTwoRow.getByRole("link", { name: "Open conversation" })).toBeVisible();

  await threadTwoRow.getByRole("link", { name: "Open conversation" }).click();
  await vi.waitFor(() => {
    expect(screen.router?.state.location.pathname).toBe("/local/thread-2");
  });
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

it("saves an assistant response as a to-do without overwriting existing server todos", async () => {
  using api = installTodosApiMock([
    {
      id: "existing-1",
      title: "Existing task",
      projectKey: "local:ledger",
      projectName: "Ledger",
      threadUrl: null,
      completed: false,
    },
  ]);

  await using screen = await render(
    <PersonalTodoList
      project={{ key: "local:ledger", name: "Ledger" }}
      source={{
        title: "First line of assistant reply",
        href: "/local/thread-9#assistant-citation=abc",
      }}
    />,
    { router: "/local/thread-9" },
  );

  await screen.getByRole("button", { name: "Save response as a to-do" }).click();
  await expect
    .element(page.getByRole("textbox", { name: "To-do title" }))
    .toHaveValue("First line of assistant reply");
  await page.getByRole("button", { name: "Add to-do" }).click();

  await vi.waitFor(() => {
    expect(api.getServerTodos()).toHaveLength(2);
  });
  expect(api.getServerTodos()[0]).toMatchObject({
    title: "First line of assistant reply",
    projectKey: "local:ledger",
    projectName: "Ledger",
    threadUrl: "/local/thread-9#assistant-citation=abc",
    completed: false,
  });
  expect(api.getServerTodos()[1]?.id).toBe("existing-1");
});
