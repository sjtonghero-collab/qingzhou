import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

const PERSONAL_TODOS_FILENAME = "personal-todos.json";

export const PersonalTodoSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  projectKey: Schema.NullOr(Schema.String),
  projectName: Schema.NullOr(Schema.String),
  threadUrl: Schema.NullOr(Schema.String),
  completed: Schema.Boolean,
  parentId: Schema.optional(Schema.String),
  image: Schema.optional(
    Schema.String.check(
      Schema.isMaxLength(600_000),
      Schema.isPattern(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/u),
    ),
  ),
});
export type PersonalTodo = typeof PersonalTodoSchema.Type;

export const PersonalTodosDocumentSchema = Schema.Struct({
  version: Schema.Literal(1),
  todos: Schema.Array(PersonalTodoSchema),
});

const PersonalTodosFileSchema = Schema.Union([
  PersonalTodosDocumentSchema,
  Schema.Array(PersonalTodoSchema),
]);

export const PersonalTodosPayloadSchema = Schema.Struct({
  todos: Schema.Array(PersonalTodoSchema),
});

const decodeTodosFile = Schema.decodeUnknownEffect(Schema.fromJsonString(PersonalTodosFileSchema));
const encodeTodosDocument = Schema.encodeEffect(Schema.fromJsonString(PersonalTodosDocumentSchema));

export class PersonalTodosStoreError extends Schema.TaggedError<PersonalTodosStoreError>()(
  "PersonalTodosStoreError",
  {
    operation: Schema.Literals(["read", "write"]),
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {}

export interface PersonalTodosStoreShape {
  readonly filePath: string;
  readonly read: Effect.Effect<ReadonlyArray<PersonalTodo>, PersonalTodosStoreError>;
  readonly write: (
    todos: ReadonlyArray<PersonalTodo>,
  ) => Effect.Effect<ReadonlyArray<PersonalTodo>, PersonalTodosStoreError>;
}

export class PersonalTodosStore extends Context.Service<
  PersonalTodosStore,
  PersonalTodosStoreShape
>()("t3/qingzhou/PersonalTodosStore") {}

const formatUtcTimestamp = (date: Date): string => date.toISOString().replace(/[-:.]/g, "");

const randomHex = (byteLength = 6): string => {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const normalizeTodo = (todo: PersonalTodo): PersonalTodo => ({
  id: todo.id,
  title: todo.title,
  projectKey: todo.projectKey,
  projectName: todo.projectName,
  threadUrl: todo.threadUrl,
  completed: todo.completed,
  ...(todo.parentId !== undefined ? { parentId: todo.parentId } : {}),
  ...(todo.image !== undefined ? { image: todo.image } : {}),
});

export const make = Effect.fn("PersonalTodosStore.make")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lock = yield* Semaphore.make(1);
  const filePath = path.join(stateDir, PERSONAL_TODOS_FILENAME);

  const backupCorruptFile = Effect.fn("PersonalTodosStore.backupCorruptFile")(function* (
    parseError: unknown,
  ) {
    const timestamp = formatUtcTimestamp(DateTime.toDateUtc(yield* DateTime.now));
    const baseBackupPath = `${filePath}.corrupt.${timestamp}`;
    const alreadyExists = yield* fs.exists(baseBackupPath).pipe(Effect.orElseSucceed(() => false));
    const backupPath = alreadyExists ? `${baseBackupPath}.${randomHex(3)}` : baseBackupPath;

    yield* fs.rename(filePath, backupPath).pipe(
      Effect.tapError((renameError) =>
        Effect.logWarning("Failed to rename corrupted personal-todos.json for backup", {
          filePath,
          backupPath,
          renameError,
        }),
      ),
      Effect.mapError(
        (cause) =>
          new PersonalTodosStoreError({
            operation: "read",
            path: filePath,
            cause,
          }),
      ),
    );
    yield* Effect.logWarning(
      "Backed up corrupted personal-todos.json and returned an empty to-do list",
      {
        filePath,
        backupPath,
        cause: parseError,
      },
    );
  });

  const read = lock.withPermits(1)(
    Effect.gen(function* () {
      const content = yield* fs.readFileString(filePath).pipe(
        Effect.catchTags({
          PlatformError: (error) =>
            error.reason._tag === "NotFound"
              ? Effect.succeed<string | null>(null)
              : Effect.fail(
                  new PersonalTodosStoreError({
                    operation: "read",
                    path: filePath,
                    cause: error,
                  }),
                ),
        }),
      );

      if (content === null) {
        return [] as ReadonlyArray<PersonalTodo>;
      }

      const decoded = yield* decodeTodosFile(content).pipe(
        Effect.matchEffect({
          onFailure: (error) => backupCorruptFile(error).pipe(Effect.as(null)),
          onSuccess: (value) => Effect.succeed(value),
        }),
      );

      if (decoded === null) {
        return [] as ReadonlyArray<PersonalTodo>;
      }

      const items = "todos" in decoded ? decoded.todos : decoded;
      return items.map(normalizeTodo);
    }),
  );

  const write = (todos: ReadonlyArray<PersonalTodo>) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const normalized = todos.map(normalizeTodo);
        const serialized = `${yield* encodeTodosDocument({ version: 1, todos: normalized })}\n`;
        const tmpPath = path.join(stateDir, `.personal-todos.${process.pid}.${randomHex(6)}.tmp`);

        yield* fs.makeDirectory(stateDir, { recursive: true });
        yield* fs.writeFileString(tmpPath, serialized).pipe(
          Effect.andThen(fs.rename(tmpPath, filePath)),
          Effect.onError(() => fs.remove(tmpPath, { force: true }).pipe(Effect.ignore)),
        );

        return normalized as ReadonlyArray<PersonalTodo>;
      }).pipe(
        Effect.mapError(
          (cause) =>
            new PersonalTodosStoreError({
              operation: "write",
              path: filePath,
              cause,
            }),
        ),
      ),
    );

  return PersonalTodosStore.of({
    filePath,
    read,
    write,
  });
});

export const layer = Layer.effect(
  PersonalTodosStore,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return yield* make(config.stateDir);
  }),
);
