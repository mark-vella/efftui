import { Effect } from "effect"
import { HttpApiBuilder, OpenApi } from "effect/http-api"

import { Api } from "@efftui/server/Api.ts"

export const DocsHandlers = HttpApiBuilder.group(Api, "docs", (handlers) => {
  const document = OpenApi.fromApi(Api)

  return handlers.handle("openapi", () => Effect.succeed(document))
})
