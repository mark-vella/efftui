import * as Alchemy from "alchemy"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import * as Cloudflare from "@alchemy.run/cloudflare"
import * as GitHub from "@alchemy.run/github"

import { provisionDemoBucket } from "./src/bucket.ts"
import { provisionCiToken } from "./src/ci-token.ts"
import { GITHUB_CONFIG } from "./src/config.ts"
import { provisionActionsConfig } from "./src/secrets.ts"
import { githubStackState } from "./src/state.ts"

export default Alchemy.Stack(
  GITHUB_CONFIG.stackName,
  {
    providers: Layer.mergeAll(Cloudflare.providers(), GitHub.providers()),
    state: githubStackState,
  },
  Effect.gen(function* () {
    const ciToken = yield* provisionCiToken
    const demoBucket = yield* provisionDemoBucket

    yield* provisionActionsConfig({
      accountId: ciToken.accountId,
      apiTokenValue: ciToken.token.value,
      demoBaseUrl: demoBucket.baseUrl,
      demoBucketName: demoBucket.bucketName,
    })

    return {
      apiTokenName: ciToken.token.name,
      demoBaseUrl: demoBucket.baseUrl,
      demoBucket: demoBucket.bucketName,
      repository: `${GITHUB_CONFIG.owner}/${GITHUB_CONFIG.repository}`,
    }
  }),
)
