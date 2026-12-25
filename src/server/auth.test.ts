import { describe, expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Headers from "effect/http/Headers"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"
import * as SessionApi from "@efftui/testing/session-api.ts"

import { UnauthorizedError } from "./Api.ts"
import { isAcceptedOrigin } from "./origin.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const header = (headers: Headers.Headers, name: string) => Option.getOrUndefined(Headers.get(headers, name))

describe("session API authorization", () => {
  it.live("a request without credentials gets 401 UnauthorizedError with a Basic challenge", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const response = yield* SessionApi.request("GET", "/api/clients", {})

        expect(response.status).toBe(401)
        expect(response.body).toBe('{"_tag":"UnauthorizedError"}')
        expect(header(response.headers, "www-authenticate")).toBe('Basic realm="efftui"')
      }),
    ),
  )

  it.live("a browser fetch without credentials gets 401 without a challenge, and a navigation gets one", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const fetched = yield* SessionApi.request("GET", "/api/clients", { "sec-fetch-mode": "cors" })
        const navigated = yield* SessionApi.request("GET", "/api/clients", { "sec-fetch-mode": "navigate" })

        expect([fetched.status, header(fetched.headers, "www-authenticate")]).toEqual([401, undefined])
        expect([navigated.status, header(navigated.headers, "www-authenticate")]).toEqual([401, 'Basic realm="efftui"'])
      }),
    ),
  )

  it.live("a wrong password or another username gets 401, and the session password gets through", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const { authorization } = yield* SessionApi.sessionCredentials
        const password = atob(authorization.slice("Basic ".length)).slice("efftui:".length)

        const wrongPassword = yield* SessionApi.request("GET", "/api/clients", {
          authorization: SessionApi.basic("efftui", `${password}x`),
        })

        const otherUser = yield* SessionApi.request("GET", "/api/clients", {
          authorization: SessionApi.basic("admin", password),
        })

        const accepted = yield* SessionApi.request("GET", "/api/clients", { authorization })

        expect([wrongPassword.status, otherUser.status, accepted.status]).toEqual([401, 401, 200])
      }),
    ),
  )

  it.live("the typed client fails with UnauthorizedError when it sends a wrong password", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClientWith("not-the-password")
        const error = yield* client.session.clients().pipe(Effect.flip)

        expect(error).toEqual(UnauthorizedError.make({}))
      }),
    ),
  )

  it.live("EFFTUI_PASSWORD becomes the password", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClientWith("chosen-password")
        const page = yield* client.session.clients()

        expect(page.clients).toEqual([])
      }),
      { environment: { EFFTUI_PASSWORD: "chosen-password" } },
    ),
  )
})

describe("session API origins", () => {
  it.live("Origin http://evil.test is rejected with 403 before credentials are checked", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const credentials = yield* SessionApi.sessionCredentials

        const withCredentials = yield* SessionApi.request("GET", "/api/clients", {
          ...credentials,
          origin: "http://evil.test",
        })

        const withoutCredentials = yield* SessionApi.request("GET", "/api/clients", { origin: "http://evil.test" })

        expect([withCredentials.status, withCredentials.body]).toEqual([
          403,
          '{"_tag":"OriginForbidden","origin":"http://evil.test"}',
        ])
        expect(withoutCredentials.status).toBe(403)
      }),
    ),
  )

  it.live("Origin http://localhost:5173 is allowed and told so in CORS headers", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const credentials = yield* SessionApi.sessionCredentials

        const response = yield* SessionApi.request("GET", "/api/clients", {
          ...credentials,
          origin: "http://localhost:5173",
        })

        const preflight = yield* SessionApi.request("OPTIONS", "/api/clients", {
          origin: "http://localhost:5173",
          "access-control-request-method": "GET",
          "access-control-request-headers": "authorization",
        })

        expect([response.status, header(response.headers, "access-control-allow-origin")]).toEqual([
          200,
          "http://localhost:5173",
        ])
        expect([
          preflight.status,
          header(preflight.headers, "access-control-allow-origin"),
          header(preflight.headers, "access-control-allow-headers"),
        ]).toEqual([204, "http://localhost:5173", "authorization"])
      }),
    ),
  )

  it.live("an origin in the cors setting is allowed and any other remote origin is not", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const credentials = yield* SessionApi.sessionCredentials

        const configured = yield* SessionApi.request("GET", "/api/clients", {
          ...credentials,
          origin: "http://192.168.1.10:3001",
        })

        const other = yield* SessionApi.request("GET", "/api/clients", {
          ...credentials,
          origin: "http://192.168.1.10:3002",
        })

        expect([configured.status, other.status]).toEqual([200, 403])
      }),
      { settings: { server: { cors: ["http://192.168.1.10:3001"] } } },
    ),
  )

  const cases: ReadonlyArray<readonly [origin: string | undefined, host: string | undefined, accepted: boolean]> = [
    [undefined, "127.0.0.1:4000", true],
    ["http://127.0.0.1:4000", "127.0.0.1:4000", true],
    ["http://192.168.1.10:4000", "192.168.1.10:4000", true],
    ["http://192.168.1.10:4001", "192.168.1.10:4000", false],
    ["http://localhost:5173", "127.0.0.1:4000", true],
    ["http://127.0.0.1:3000", "127.0.0.1:4000", true],
    ["http://localhost", "127.0.0.1:4000", false],
    ["https://localhost:5173", "127.0.0.1:4000", false],
    ["http://localhost.evil.test:80", "127.0.0.1:4000", false],
    ["tauri://localhost", "127.0.0.1:4000", false],
    ["https://app.opencode.ai", "127.0.0.1:4000", false],
    ["null", "127.0.0.1:4000", false],
  ]

  for (const [origin, host, accepted] of cases) {
    it.effect(
      `Origin ${origin ?? "(none)"} for host ${host ?? "(none)"} is ${accepted ? "accepted" : "rejected"}`,
      () =>
        Effect.sync(() => {
          expect(
            isAcceptedOrigin({
              origin: Option.fromUndefinedOr(origin),
              host: Option.fromUndefinedOr(host),
              cors: [],
            }),
          ).toBe(accepted)
        }),
    )
  }
})
