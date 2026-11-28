import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentHttpApi, ProviderInstanceId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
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
import { resolveAntigravityInstanceDirectories } from "../provider/antigravityAuthSupport.ts";
import * as AntigravityQuotaRoute from "./AntigravityQuotaRoute.ts";
import * as AntigravityQuotaService from "./AntigravityQuotaService.ts";
import * as AntigravityQuotaStore from "./AntigravityQuotaStore.ts";

const DEV_TOKEN = "qingzhou-antigravity-quota-dev-token-that-is-long-enough";

class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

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

function makeTestApp(
  tempDir: string,
  options?: AntigravityQuotaService.AntigravityQuotaServiceOptions,
) {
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

  const layerQuotaService = Layer.effect(
    AntigravityQuotaService.AntigravityQuotaService,
    AntigravityQuotaService.make(options),
  ).pipe(Layer.provide(AntigravityQuotaStore.layer));

  const layerRoutes = Layer.mergeAll(
    HttpApiBuilder.layer(AuthTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
    ),
    AntigravityQuotaRoute.layerRoutes.pipe(Layer.provide(layerQuotaService)),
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

  return { layerRoutes };
}

it("parses official agy /usage JSON output into normalized Gemini and Claude pools", () => {
  const stdout = [
    "some diagnostic log line",
    JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  window: "weekly",
                  remaining_fraction: 0.94,
                  reset_time: "2026-12-03T00:00:00Z",
                },
                {
                  window: "5h",
                  remaining_fraction: 0.754,
                  reset_time: "2026-11-28T15:39:00Z",
                },
                {
                  window: "5h",
                  disabled: true,
                  remaining_fraction: 0.1,
                },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                {
                  window: "5h",
                  remaining_fraction: 1,
                  reset_time: "1970-01-01T00:00:00Z",
                },
              ],
            },
          ],
        },
      },
    }),
  ].join("\n");

  expect(AntigravityQuotaService.parseAgyUsageOutput(stdout)).toEqual([
    {
      id: "gemini",
      name: "Gemini Models",
      buckets: [
        { window: "5h", remainingPercent: 75, resetsAt: "2026-11-28T15:39:00.000Z" },
        { window: "weekly", remainingPercent: 94, resetsAt: "2026-12-03T00:00:00.000Z" },
      ],
    },
    {
      id: "claude",
      name: "Claude and GPT models",
      buckets: [{ window: "5h", remainingPercent: 100, resetsAt: null }],
    },
  ]);
});

it.effect(
  "refreshes only the requested single account independently and persists cache to disk",
  () =>
    Effect.gen(function* () {
      const requestContext = yield* makeRequestContext;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const digest = yield* Digest.Digest;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "qingzhou-agy-quota-route-" });
      const stateDir = path.join(tempDir, "userdata");

      for (const id of ["antigravity", "antigravity_2"]) {
        const dirs = yield* resolveAntigravityInstanceDirectories(
          stateDir,
          ProviderInstanceId.make(id),
        ).pipe(
          Effect.provideService(Digest.Digest, digest),
          Effect.provideService(Path.Path, path),
        );
        const acpDir = path.join(dirs.profile, "antigravity-acp");
        yield* fs.makeDirectory(acpDir, { recursive: true });
        yield* fs.writeFileString(path.join(acpDir, "antigravity-oauth-token"), `token-${id}`);
      }

      const refreshedInstances: string[] = [];
      const { layerRoutes } = makeTestApp(tempDir, {
        findBinary: Effect.succeed("/mock/bin/agy"),
        runAgyUsage: (input) => {
          refreshedInstances.push(input.instanceId);
          const pct = input.instanceId === "antigravity" ? 0.76 : 0.38;
          return Effect.succeed({
            exitCode: 0,
            stderr: "",
            stdout: JSON.stringify({
              status: "SUCCESS",
              command: {
                name: "usage",
                data: {
                  groups: [
                    {
                      name: "Gemini Models",
                      buckets: [
                        {
                          window: "5h",
                          remaining_fraction: pct,
                          reset_time: "2026-11-28T15:39:00Z",
                        },
                      ],
                    },
                  ],
                },
              },
            }),
          });
        },
      });

      yield* Effect.acquireUseRelease(
        Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
        ({ handler }) =>
          Effect.promise(async () => {
            const unauth = await handler(
              new Request("http://127.0.0.1/api/qingzhou/antigravity-quota", { method: "GET" }),
              requestContext,
            );
            expect(unauth.status).toBe(401);

            const cookie = await issueBrowserSessionCookie(handler, requestContext, DEV_TOKEN);

            const initial = await handler(
              new Request("http://127.0.0.1/api/qingzhou/antigravity-quota", {
                method: "GET",
                headers: { cookie },
              }),
              requestContext,
            );
            expect(initial.status).toBe(200);
            expect(await initial.json()).toEqual({ entries: {} });
            expect(refreshedInstances).toEqual([]);

            const refreshBig = await handler(
              new Request("http://127.0.0.1/api/qingzhou/antigravity-quota/refresh", {
                method: "POST",
                headers: { "content-type": "application/json", cookie },
                body: JSON.stringify({ instanceId: "antigravity" }),
              }),
              requestContext,
            );
            expect(refreshBig.status).toBe(200);
            const bigBody = (await refreshBig.json()) as {
              entry: { instanceId: string };
              entries: Record<
                string,
                { pools: Array<{ buckets: Array<{ remainingPercent: number }> }> }
              >;
            };
            expect(bigBody.entry.instanceId).toBe("antigravity");
            expect(Object.keys(bigBody.entries)).toEqual(["antigravity"]);
            expect(bigBody.entries["antigravity"]?.pools[0]?.buckets[0]?.remainingPercent).toBe(76);
            expect(refreshedInstances).toEqual(["antigravity"]);

            const refreshSmall = await handler(
              new Request("http://127.0.0.1/api/qingzhou/antigravity-quota/refresh", {
                method: "POST",
                headers: { "content-type": "application/json", cookie },
                body: JSON.stringify({ instanceId: "antigravity_2" }),
              }),
              requestContext,
            );
            expect(refreshSmall.status).toBe(200);
            const smallBody = (await refreshSmall.json()) as {
              entries: Record<
                string,
                { pools: Array<{ buckets: Array<{ remainingPercent: number }> }> }
              >;
            };
            expect(Object.keys(smallBody.entries).sort()).toEqual(["antigravity", "antigravity_2"]);
            expect(smallBody.entries["antigravity"]?.pools[0]?.buckets[0]?.remainingPercent).toBe(
              76,
            );
            expect(smallBody.entries["antigravity_2"]?.pools[0]?.buckets[0]?.remainingPercent).toBe(
              38,
            );
            expect(refreshedInstances).toEqual(["antigravity", "antigravity_2"]);

            const badInstance = await handler(
              new Request("http://127.0.0.1/api/qingzhou/antigravity-quota/refresh", {
                method: "POST",
                headers: { "content-type": "application/json", cookie },
                body: JSON.stringify({ instanceId: "../escape" }),
              }),
              requestContext,
            );
            expect(badInstance.status).toBe(400);
          }),
        ({ dispose }) => Effect.promise(() => dispose()),
      );

      const cacheDisk = yield* fs.readFileString(
        path.join(stateDir, "antigravity-quota-cache.json"),
      );
      const parsedCache = JSON.parse(cacheDisk) as {
        version: number;
        entries: Record<string, unknown>;
      };
      expect(parsedCache.version).toBe(1);
      expect(Object.keys(parsedCache.entries).sort()).toEqual(["antigravity", "antigravity_2"]);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
