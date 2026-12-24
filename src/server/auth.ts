import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as String from "effect/String"
import * as SecureRandom from "effect/crypto/SecureRandom"
import * as Base64Url from "effect/encoding/Base64Url"
import * as Headers from "effect/http/Headers"
import * as HttpEffect from "effect/http/HttpEffect"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { timingSafeEqual } from "node:crypto"

import { Authorization, UnauthorizedError } from "./Api.ts"
import { SessionEndpoint } from "./SessionEndpoint.ts"

export const Username = "efftui"

const PasswordVariable = "EFFTUI_PASSWORD"

const Challenge = 'Basic realm="efftui"'

/**
 * `EFFTUI_PASSWORD` when it is set and not empty, otherwise 32 random bytes in base64url. The variable is then removed
 * from this process's environment, so the processes it starts (the editor) do not inherit it.
 */
export const sessionPassword = Effect.gen(function* () {
  const configured = Option.filter(yield* Config.option(Config.String(PasswordVariable)), String.isNonEmpty)

  yield* Effect.sync(() => {
    delete process.env[PasswordVariable]
  })

  return yield* Option.match(configured, {
    onSome: (password) => Effect.succeed(Redacted.make(password)),
    onNone: () =>
      SecureRandom.SecureRandom.use((random) => random.randomBytes(32)).pipe(
        Effect.map((bytes) => Redacted.make(Base64Url.encode(bytes))),
      ),
  })
}).pipe(Effect.withSpan("SessionServer.password"))

const utf8 = new TextEncoder()

const sameText = (given: string, expected: string) => {
  const givenBytes = utf8.encode(given)
  const expectedBytes = utf8.encode(expected)

  return givenBytes.length === expectedBytes.length && timingSafeEqual(givenBytes, expectedBytes)
}

/** Browsers prompt for a Basic challenge even on fetch, so only non-browser requests and navigations get one. */
const wantsChallenge = (request: HttpServerRequest.HttpServerRequest) =>
  Option.match(Headers.get(request.headers, "sec-fetch-mode"), {
    onNone: () => true,
    onSome: (mode) => mode === "navigate",
  })

export const authorizationLayer = Layer.effect(
  Authorization,
  SessionEndpoint.useSync(({ password }) =>
    Authorization.of({
      basic: Effect.fnUntraced(function* (handler, { credential }) {
        if (
          credential.username === Username &&
          sameText(Redacted.value(credential.password), Redacted.value(password))
        ) {
          return yield* handler
        }

        const request = yield* HttpServerRequest.HttpServerRequest

        if (wantsChallenge(request)) {
          yield* HttpEffect.appendPreResponseHandler((_request, response) =>
            Effect.succeed(HttpServerResponse.setHeader(response, "www-authenticate", Challenge)),
          )
        }

        return yield* UnauthorizedError.make({})
      }),
    }),
  ),
)
