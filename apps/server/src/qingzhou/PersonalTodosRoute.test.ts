import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentHttpApi } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Etag from "effect/http/Etag";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as AuthHttp from "../auth/http.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as PersonalTodosRoute from "./PersonalTodosRoute.ts";
import type { PersonalTodo } from "./PersonalTodosStore.ts";

const DEV_TOKEN = "qingzhou-personal-todos-dev-token-that-is-long-enough";

class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

const makeTestApp = (prefix: string) => {
  const layerConfig = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return {
        ...config,
        mode: "web",
        devUrl: new URL("http://127.0.0.1:5173"),
        devAuthToken: Redacted.make(DEV_TOKEN),
      } satisfies ServerConfig.ServerConfig["Service"];
    }),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix })));

  const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(layerConfig),
  );

  const layerRoutes = Layer.mergeAll(
    HttpApiBuilder.layer(AuthTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
    ),
    PersonalTodosRoute.layer,
  ).pipe(
    Layer.provide(ServerHttp.layerBrowserApiCors),
    Layer.provideMerge(layerEnvironmentAuth),
    Layer.provideMerge(layerConfig),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  return { layerRoutes, layerConfig };
};

const makeRequestContext = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
    get: () => Effect.succeedNone,
    set: () => Effect.void,
    create: () => Effect.void,
    getOrCreateRandom: () => Effect.die("Not used by these routes."),
    remove: () => Effect.void,
  });
  return Context.make(SecureRandom.SecureRandom, random).pipe(
    Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
  );
});

const issueBrowserSessionCookie = async <R>(
  handler: (request: Request, context: Context.Context<R>) => Promise<Response>,
  requestContext: Context.Context<R>,
  credential: string,
) => {
  const response = await handler(
    new Request("http://127.0.0.1/api/auth/browser-session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential }),
    }),
    requestContext,
  );
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie()[0];
  expect(cookie).toBeDefined();
  return cookie!.split(";", 1)[0]!;
};

it.effect("rejects unauthenticated requests to /api/qingzhou/todos with 401", () =>
  Effect.gen(function* () {
    const requestContext = yield* makeRequestContext;
    const { layerRoutes } = makeTestApp("qingzhou-todos-route-unauth-");
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      ({ handler }) =>
        Effect.promise(async () => {
          const getResponse = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", { method: "GET" }),
            requestContext,
          );
          expect(getResponse.status).toBe(401);

          const putResponse = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ todos: [] }),
            }),
            requestContext,
          );
          expect(putResponse.status).toBe(401);
        }),
      ({ dispose }) => Effect.promise(() => dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("GET and PUT /api/qingzhou/todos round-trip todo items with valid auth", () =>
  Effect.gen(function* () {
    const requestContext = yield* makeRequestContext;
    const { layerRoutes } = makeTestApp("qingzhou-todos-route-roundtrip-");
    yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      ({ handler }) =>
        Effect.promise(async () => {
          const cookie = await issueBrowserSessionCookie(handler, requestContext, DEV_TOKEN);

          const initialGet = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", {
              method: "GET",
              headers: { cookie },
            }),
            requestContext,
          );
          expect(initialGet.status).toBe(200);
          expect(await initialGet.json()).toEqual({ todos: [] });

          const todos: PersonalTodo[] = [
            {
              id: "todo-1",
              title: "Ship persisted todos",
              projectKey: "local:/workspace",
              projectName: "Qingzhou",
              threadUrl: "/local/thread-42",
              completed: false,
              image:
                "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRysAAAAASUVORK5CYII=",
            },
            {
              id: "todo-2",
              title: "Verify mobile remote sync",
              projectKey: "local:/workspace",
              projectName: "Qingzhou",
              threadUrl: null,
              completed: true,
              parentId: "todo-1",
            },
          ];

          const putResponse = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", {
              method: "PUT",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({ todos }),
            }),
            requestContext,
          );
          expect(putResponse.status).toBe(200);
          expect(await putResponse.json()).toEqual({ todos });

          const reloadGet = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", {
              method: "GET",
              headers: { cookie },
            }),
            requestContext,
          );
          expect(reloadGet.status).toBe(200);
          expect(await reloadGet.json()).toEqual({ todos });
        }),
      ({ dispose }) => Effect.promise(() => dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("enforces orchestration:operate scope on PUT while allowing read scope on GET", () =>
  Effect.gen(function* () {
    const requestContext = yield* makeRequestContext;
    const { layerRoutes } = makeTestApp("qingzhou-todos-route-scope-");
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      ({ handler }) =>
        Effect.promise(async () => {
          const fullCookie = await issueBrowserSessionCookie(handler, requestContext, DEV_TOKEN);

          const pairingResponse = await handler(
            new Request("http://127.0.0.1/api/auth/pairing-token", {
              method: "POST",
              headers: { "content-type": "application/json", cookie: fullCookie },
              body: JSON.stringify({ scopes: ["orchestration:read"] }),
            }),
            requestContext,
          );
          expect(pairingResponse.status).toBe(200);
          const { credential } = (await pairingResponse.json()) as { credential: string };
          const readOnlyCookie = await issueBrowserSessionCookie(
            handler,
            requestContext,
            credential,
          );

          const getResponse = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", {
              method: "GET",
              headers: { cookie: readOnlyCookie },
            }),
            requestContext,
          );
          expect(getResponse.status).toBe(200);

          const putResponse = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", {
              method: "PUT",
              headers: { "content-type": "application/json", cookie: readOnlyCookie },
              body: JSON.stringify({ todos: [] }),
            }),
            requestContext,
          );
          expect(putResponse.status).toBe(403);
        }),
      ({ dispose }) => Effect.promise(() => dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("returns 400 on malformed todo payload without overwriting saved todos", () =>
  Effect.gen(function* () {
    const requestContext = yield* makeRequestContext;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "qingzhou-todos-route-bad-" });

    const layerConfig = Layer.effect(
      ServerConfig.ServerConfig,
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        return {
          ...config,
          mode: "web",
          devUrl: new URL("http://127.0.0.1:5173"),
          devAuthToken: Redacted.make(DEV_TOKEN),
        } satisfies ServerConfig.ServerConfig["Service"];
      }),
    ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), tempDir)));

    const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provide(SqlitePersistence.layerMemory),
      Layer.provide(ServerSecretStore.layer),
      Layer.provide(ServerEnvironment.layerIdentity),
      Layer.provide(layerConfig),
    );

    const layerRoutes = Layer.mergeAll(
      HttpApiBuilder.layer(AuthTestApi).pipe(
        Layer.provide(AuthHttp.layer),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
      ),
      PersonalTodosRoute.layer,
    ).pipe(
      Layer.provide(ServerHttp.layerBrowserApiCors),
      Layer.provideMerge(layerEnvironmentAuth),
      Layer.provideMerge(layerConfig),
      Layer.provideMerge(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

    yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      ({ handler }) =>
        Effect.promise(async () => {
          const cookie = await issueBrowserSessionCookie(handler, requestContext, DEV_TOKEN);

          const validTodo: PersonalTodo = {
            id: "keep-me",
            title: "Keep this item",
            projectKey: null,
            projectName: null,
            threadUrl: null,
            completed: false,
          };
          const seed = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", {
              method: "PUT",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({ todos: [validTodo] }),
            }),
            requestContext,
          );
          expect(seed.status).toBe(200);

          const badSyntax = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", {
              method: "PUT",
              headers: { "content-type": "application/json", cookie },
              body: "{bad json",
            }),
            requestContext,
          );
          expect(badSyntax.status).toBe(400);

          const missingField = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", {
              method: "PUT",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({}),
            }),
            requestContext,
          );
          expect(missingField.status).toBe(400);

          const invalidItem = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", {
              method: "PUT",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({ todos: [{ id: 123, title: null, completed: "yes" }] }),
            }),
            requestContext,
          );
          expect(invalidItem.status).toBe(400);

          const persisted = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", {
              method: "GET",
              headers: { cookie },
            }),
            requestContext,
          );
          expect(persisted.status).toBe(200);
          expect(await persisted.json()).toEqual({ todos: [validTodo] });
        }),
      ({ dispose }) => Effect.promise(() => dispose()),
    );

    const diskContent = yield* fs.readFileString(
      path.join(tempDir, "userdata", "personal-todos.json"),
    );
    expect(JSON.parse(diskContent)).toEqual({
      version: 1,
      todos: [
        {
          id: "keep-me",
          title: "Keep this item",
          projectKey: null,
          projectName: null,
          threadUrl: null,
          completed: false,
        },
      ],
    });
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("allows CORS preflight for PUT /api/qingzhou/todos", () =>
  Effect.gen(function* () {
    const requestContext = yield* makeRequestContext;
    const { layerRoutes } = makeTestApp("qingzhou-todos-route-cors-");
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      ({ handler }) =>
        Effect.promise(async () => {
          const preflight = await handler(
            new Request("http://127.0.0.1/api/qingzhou/todos", {
              method: "OPTIONS",
              headers: {
                origin: "t3code://app",
                "access-control-request-method": "PUT",
                "access-control-request-headers": "authorization, content-type",
              },
            }),
            requestContext,
          );
          expect(preflight.status).toBe(204);
          const methods = (preflight.headers.get("access-control-allow-methods") ?? "")
            .split(",")
            .map((method) => method.trim().toUpperCase());
          expect(methods).toContain("PUT");
        }),
      ({ dispose }) => Effect.promise(() => dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
