import * as Config from "effect/Config"
import * as Effect from "effect/Effect"

import * as Cloudflare from "@alchemy.run/cloudflare"

import { GITHUB_CONFIG } from "./config.ts"

export const provisionCiToken = Effect.gen(function* () {
  const environment = yield* yield* Cloudflare.CloudflareEnvironment

  // Refuse to mint a CI token if the active profile points at a different account.
  yield* Config.Literal(environment.accountId, "CLOUDFLARE_ACCOUNT_ID")

  const token = yield* Cloudflare.ApiToken.AccountApiToken("CiToken", {
    accountId: environment.accountId,
    name: GITHUB_CONFIG.ciTokenName,
    policies: [
      {
        effect: "allow",
        permissionGroups: [...GITHUB_CONFIG.ciPermissionGroups],
        resources: {
          [`com.cloudflare.api.account.${environment.accountId}`]: "*",
        },
      },
    ],
  })

  return { accountId: environment.accountId, token }
})
