import * as Effect from "effect/Effect"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as OpenApi from "effect/http-api/OpenApi"

import { Api } from "@efftui/server/Api.ts"

export const DocsHandlers = HttpApiBuilder.group(Api, "docs", (handlers) => {
  const document = OpenApi.fromApi(Api)

  return handlers.handle("openapi", () => Effect.succeed(document))
})
