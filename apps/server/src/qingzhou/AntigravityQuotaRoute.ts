import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import { API_MAX_BODY_BYTES } from "../http.ts";
import * as AntigravityQuotaService from "./AntigravityQuotaService.ts";

const ANTIGRAVITY_QUOTA_ROUTE = "/api/qingzhou/antigravity-quota";
const ANTIGRAVITY_QUOTA_REFRESH_ROUTE = "/api/qingzhou/antigravity-quota/refresh";

const NO_STORE_HEADERS = {
  "cache-control": "no-store",
} as const;

const RefreshRequestSchema = Schema.Struct({
  instanceId: Schema.String,
});

const decodeRefreshRequest = Schema.decodeUnknownEffect(RefreshRequestSchema);

function statusForRefreshReason(
  reason: AntigravityQuotaService.AntigravityQuotaRefreshFailureReason,
): number {
  switch (reason) {
    case "invalid_instance":
      return 400;
    case "not_signed_in":
    case "auth_expired":
      return 422;
    case "cli_not_found":
      return 503;
    case "timeout":
      return 504;
    case "query_failed":
      return 502;
  }
}

export const layerRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const quotaService = yield* AntigravityQuotaService.AntigravityQuotaService;
    const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;

    const authenticateWithScope = Effect.fnUntraced(function* (
      scope: typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope,
    ) {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
        Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
          failEnvironmentAuthInvalid(
            EnvironmentAuth.serverAuthCredentialReason(error),
            EnvironmentAuth.serverAuthDpopFailureReason(error),
          ),
        ),
        Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
          failEnvironmentInternal("internal_error", error),
        ),
      );
      if (!session.scopes.includes(scope)) {
        return yield* failEnvironmentScopeRequired(scope);
      }
      return session;
    });

    const getQuotaRoute = HttpRouter.add(
      "GET",
      ANTIGRAVITY_QUOTA_ROUTE,
      Effect.gen(function* () {
        yield* authenticateWithScope(AuthOrchestrationReadScope);
        const entries = yield* quotaService.readCached.pipe(
          Effect.catch((error) => failEnvironmentInternal("internal_error", error)),
        );
        return HttpServerResponse.jsonUnsafe({ entries }, { headers: NO_STORE_HEADERS });
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
          EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
        }),
      ),
    );

    const refreshQuotaRoute = HttpRouter.add(
      "POST",
      ANTIGRAVITY_QUOTA_REFRESH_ROUTE,
      Effect.gen(function* () {
        yield* authenticateWithScope(AuthOrchestrationOperateScope);
        const request = yield* HttpServerRequest.HttpServerRequest;
        const payload = yield* request.json.pipe(
          Effect.provideService(
            HttpIncomingMessage.MaxBodySize,
            ByteSize.bytes(API_MAX_BODY_BYTES),
          ),
          Effect.flatMap(decodeRefreshRequest),
          Effect.option,
        );
        if (payload._tag === "None") {
          return HttpServerResponse.jsonUnsafe(
            { code: "invalid_request", reason: "invalid_instance" },
            { status: 400, headers: NO_STORE_HEADERS },
          );
        }

        const result = yield* quotaService.refreshInstance(payload.value.instanceId).pipe(
          Effect.matchEffect({
            onFailure: (error) => {
              if (error._tag === "AntigravityQuotaRefreshError") {
                return Effect.succeed(
                  HttpServerResponse.jsonUnsafe(
                    { code: "refresh_failed", reason: error.reason, message: error.message },
                    { status: statusForRefreshReason(error.reason), headers: NO_STORE_HEADERS },
                  ),
                );
              }
              return failEnvironmentInternal("internal_error", error);
            },
            onSuccess: (data) =>
              Effect.succeed(HttpServerResponse.jsonUnsafe(data, { headers: NO_STORE_HEADERS })),
          }),
        );
        return result;
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
          EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
        }),
      ),
    );

    return Layer.mergeAll(getQuotaRoute, refreshQuotaRoute);
  }),
);

export const layer = layerRoutes.pipe(Layer.provide(AntigravityQuotaService.layer));
