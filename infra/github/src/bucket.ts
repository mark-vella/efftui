import * as Output from "alchemy/Output"
import * as Effect from "effect/Effect"

import * as Cloudflare from "@alchemy.run/cloudflare"

import { GITHUB_CONFIG } from "./config.ts"

export const provisionDemoBucket = Effect.gen(function* () {
  const bucket = yield* Cloudflare.R2.Bucket("Demos", {
    jurisdiction: GITHUB_CONFIG.bucketJurisdiction,
    lifecycleRules: [
      {
        deleteObjectsTransition: {
          condition: {
            maxAge: GITHUB_CONFIG.demoRetentionSeconds,
            type: "Age",
          },
        },
        id: "expire-pr-demos",
        prefix: "pr-",
      },
    ],
    publicAccess: true,
  })

  const baseUrl = Output.interpolate`https://${bucket.publicDomain.as<string>()}`

  return {
    baseUrl,
    bucket,
    bucketName: bucket.bucketName,
  }
})
