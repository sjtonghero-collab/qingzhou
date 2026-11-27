import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import * as ServerConfig from "../config.ts";
import * as PersonalTodosStore from "./PersonalTodosStore.ts";

const makeTestLayer = (prefix: string) => {
  const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provide(NodeServices.layer),
  );
  const layerStore = PersonalTodosStore.layer.pipe(
    Layer.provide(layerConfig),
    Layer.provide(NodeServices.layer),
  );
  return Layer.mergeAll(layerConfig, layerStore, NodeServices.layer);
};

it.effect("returns empty list when personal-todos.json does not exist", () =>
  Effect.gen(function* () {
    const store = yield* PersonalTodosStore.PersonalTodosStore;
    const fs = yield* FileSystem.FileSystem;

    const todos = yield* store.read;
    expect(todos).toEqual([]);
    expect(yield* fs.exists(store.filePath)).toBe(false);
  }).pipe(Effect.provide(makeTestLayer("qingzhou-todos-missing-"))),
);

it.effect("atomically persists parent and child todos and reloads identically", () =>
  Effect.gen(function* () {
    const store = yield* PersonalTodosStore.PersonalTodosStore;
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;

    const items: ReadonlyArray<PersonalTodosStore.PersonalTodo> = [
      {
        id: "todo-parent",
        title: "Verify Qingzhou release",
        projectKey: "local:/repo",
        projectName: "Qingzhou",
        threadUrl: "/local/thread-1",
        completed: false,
      },
      {
        id: "todo-child",
        title: "Check auto-update",
        projectKey: "local:/repo",
        projectName: "Qingzhou",
        threadUrl: null,
        completed: true,
        parentId: "todo-parent",
      },
    ];

    const written = yield* store.write(items);
    expect(written).toEqual(items);

    const raw = yield* fs.readFileString(store.filePath);
    expect(JSON.parse(raw)).toEqual({ version: 1, todos: items });

    const entries = yield* fs.readDirectory(config.stateDir);
    expect(entries.filter((entry) => entry.includes(".tmp"))).toEqual([]);

    const reloadedStore = yield* PersonalTodosStore.make(config.stateDir);
    expect(yield* reloadedStore.read).toEqual(items);
  }).pipe(Effect.provide(makeTestLayer("qingzhou-todos-atomic-"))),
);

it.effect("reads legacy plain array format seamlessly", () =>
  Effect.gen(function* () {
    const store = yield* PersonalTodosStore.PersonalTodosStore;
    const fs = yield* FileSystem.FileSystem;

    const legacy: ReadonlyArray<PersonalTodosStore.PersonalTodo> = [
      {
        id: "legacy-1",
        title: "Migrated item",
        projectKey: null,
        projectName: null,
        threadUrl: null,
        completed: false,
      },
    ];
    yield* fs.writeFileString(store.filePath, JSON.stringify(legacy));

    expect(yield* store.read).toEqual(legacy);
  }).pipe(Effect.provide(makeTestLayer("qingzhou-todos-legacy-"))),
);

it.effect("serializes concurrent writes without corrupting the file or leaking temp files", () =>
  Effect.gen(function* () {
    const store = yield* PersonalTodosStore.PersonalTodosStore;
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;

    const batches = Array.from({ length: 12 }, (_, index) => [
      {
        id: `batch-${index}`,
        title: `Concurrent write ${index}`,
        projectKey: null,
        projectName: null,
        threadUrl: null,
        completed: index % 2 === 0,
      },
    ]);

    yield* Effect.forEach(batches, (batch) => store.write(batch), {
      concurrency: "unbounded",
      discard: true,
    });

    const finalTodos = yield* store.read;
    expect(finalTodos).toHaveLength(1);
    expect(finalTodos[0]?.id).toMatch(/^batch-\d+$/);

    const entries = yield* fs.readDirectory(config.stateDir);
    expect(entries.filter((entry) => entry.includes(".tmp"))).toEqual([]);
  }).pipe(Effect.provide(makeTestLayer("qingzhou-todos-concurrent-"))),
);

it.effect(
  "backs up corrupted JSON as .corrupt.<ts> and returns empty list instead of failing",
  () =>
    Effect.gen(function* () {
      const store = yield* PersonalTodosStore.PersonalTodosStore;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const brokenContent = "{ this is not valid json";
      yield* fs.writeFileString(store.filePath, brokenContent);

      const todos = yield* store.read;
      expect(todos).toEqual([]);
      expect(yield* fs.exists(store.filePath)).toBe(false);

      const entries = yield* fs.readDirectory(config.stateDir);
      const backups = entries.filter((entry) =>
        /^personal-todos\.json\.corrupt\.\d{8}T\d{9}Z/.test(entry),
      );
      expect(backups).toHaveLength(1);
      expect(yield* fs.readFileString(path.join(config.stateDir, backups[0]!))).toBe(brokenContent);
    }).pipe(Effect.provide(makeTestLayer("qingzhou-todos-corrupt-json-"))),
);

it.effect(
  "backs up schema-invalid JSON as .corrupt.<ts> and returns empty list instead of failing",
  () =>
    Effect.gen(function* () {
      const store = yield* PersonalTodosStore.PersonalTodosStore;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const invalidSchemaContent = JSON.stringify({
        version: 1,
        todos: [{ id: 123, title: null, completed: "nope" }],
      });
      yield* fs.writeFileString(store.filePath, invalidSchemaContent);

      const todos = yield* store.read;
      expect(todos).toEqual([]);
      expect(yield* fs.exists(store.filePath)).toBe(false);

      const entries = yield* fs.readDirectory(config.stateDir);
      const backups = entries.filter((entry) =>
        /^personal-todos\.json\.corrupt\.\d{8}T\d{9}Z/.test(entry),
      );
      expect(backups).toHaveLength(1);
      expect(yield* fs.readFileString(path.join(config.stateDir, backups[0]!))).toBe(
        invalidSchemaContent,
      );
    }).pipe(Effect.provide(makeTestLayer("qingzhou-todos-corrupt-schema-"))),
);

it.effect("fails read instead of returning empty list when backing up a corrupted file fails", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const realFs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const filePath = path.join(config.stateDir, "personal-todos.json");
    const brokenContent = "{corrupt-and-locked";
    yield* realFs.writeFileString(filePath, brokenContent);

    const failingRenameFs = FileSystem.FileSystem.of({
      ...realFs,
      rename: (oldPath, newPath) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "rename",
            pathOrDescriptor: `${oldPath} -> ${newPath}`,
            description: "Simulated EACCES while backing up corrupted todos file",
          }),
        ),
    });

    const store = yield* PersonalTodosStore.make(config.stateDir).pipe(
      Effect.provideService(FileSystem.FileSystem, failingRenameFs),
    );

    const exit = yield* Effect.exit(store.read);
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const failure = exit.cause.reasons[0];
      expect(failure?._tag).toBe("Fail");
      if (failure?._tag === "Fail") {
        expect(failure.error).toBeInstanceOf(PersonalTodosStore.PersonalTodosStoreError);
        expect(failure.error.operation).toBe("read");
      }
    }
    expect(yield* realFs.exists(filePath)).toBe(true);
    expect(yield* realFs.readFileString(filePath)).toBe(brokenContent);
  }).pipe(Effect.provide(makeTestLayer("qingzhou-todos-corrupt-rename-fail-"))),
);
