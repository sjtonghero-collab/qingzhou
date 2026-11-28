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
import * as PersonalTodosStore from "./PersonalTodosStore.ts";

const PERSONAL_TODOS_ROUTE = "/api/qingzhou/todos";
// The existing API saves the whole list, including compressed image attachments.
const MAX_TODO_DOCUMENT_BYTES = 16 * 1024 * 1024;

const NO_STORE_HEADERS = {
  "cache-control": "no-store",
} as const;

const decodePayload = Schema.decodeUnknownEffect(PersonalTodosStore.PersonalTodosPayloadSchema);

const layerRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const store = yield* PersonalTodosStore.PersonalTodosStore;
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

    const getTodosRoute = HttpRouter.add(
      "GET",
      PERSONAL_TODOS_ROUTE,
      Effect.gen(function* () {
        yield* authenticateWithScope(AuthOrchestrationReadScope);
        const todos = yield* store.read.pipe(
          Effect.catch((error) => failEnvironmentInternal("internal_error", error)),
        );
        return HttpServerResponse.jsonUnsafe({ todos }, { headers: NO_STORE_HEADERS });
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
          EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
        }),
      ),
    );

    const putTodosRoute = HttpRouter.add(
      "PUT",
      PERSONAL_TODOS_ROUTE,
      Effect.gen(function* () {
        yield* authenticateWithScope(AuthOrchestrationOperateScope);
        const request = yield* HttpServerRequest.HttpServerRequest;
        const payload = yield* request.json.pipe(
          Effect.provideService(
            HttpIncomingMessage.MaxBodySize,
            ByteSize.bytes(MAX_TODO_DOCUMENT_BYTES),
          ),
          Effect.flatMap(decodePayload),
          Effect.option,
        );
        if (payload._tag === "None") {
          return HttpServerResponse.jsonUnsafe(
            { code: "invalid_request", reason: "invalid_todos_payload" },
            { status: 400, headers: NO_STORE_HEADERS },
          );
        }
        const todos = yield* store
          .write(payload.value.todos)
          .pipe(Effect.catch((error) => failEnvironmentInternal("internal_error", error)));
        return HttpServerResponse.jsonUnsafe({ todos }, { headers: NO_STORE_HEADERS });
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
          EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
        }),
      ),
    );

    return Layer.mergeAll(getTodosRoute, putTodosRoute);
  }),
);

export const layer = layerRoutes.pipe(Layer.provide(PersonalTodosStore.layer));
