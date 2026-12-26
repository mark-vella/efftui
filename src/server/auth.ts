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
// Effect's Mac.timingSafeEqual is a JavaScript loop, which cannot promise constant time.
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
export const takeSessionPassword = Effect.gen(function* () {
  const maybePassword = yield* Config.String(PasswordVariable).pipe(
    Config.option,
    Config.map(Option.filter(String.isNonEmpty)),
  )

  yield* Effect.sync(() => {
    delete process.env[PasswordVariable]
  })

  return yield* Option.match(maybePassword, {
    onSome: (password) => Effect.succeed(Redacted.make(password)),
    onNone: () =>
      SecureRandom.SecureRandom.use((random) => random.randomBytes(32)).pipe(
        Effect.map(Base64Url.encode),
        Effect.map((password) => Redacted.make(password)),
      ),
  })
}).pipe(Effect.withSpan("SessionServer.password"))

const sameText = (given: string, expected: string) => {
  const givenBytes = new TextEncoder().encode(given)
  const expectedBytes = new TextEncoder().encode(expected)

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
  SessionEndpoint.useSync((endpoint) =>
    Authorization.of({
      basic: Effect.fnUntraced(function* (handler, options) {
        if (
          options.credential.username === Username &&
          sameText(Redacted.value(options.credential.password), Redacted.value(endpoint.password))
        ) {
          return yield* handler
        }

        const request = yield* HttpServerRequest.HttpServerRequest

        if (wantsChallenge(request)) {
          yield* HttpEffect.appendPreResponseHandler((_request, response) =>
            response.pipe(HttpServerResponse.setHeader("www-authenticate", Challenge), Effect.succeed),
          )
        }

        return yield* UnauthorizedError.make({})
      }),
    }),
  ),
)
