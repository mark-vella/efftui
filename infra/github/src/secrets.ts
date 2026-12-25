import type * as Output from "alchemy/Output"
import * as RemovalPolicy from "alchemy/RemovalPolicy"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"

import * as GitHub from "@alchemy.run/github"

import { GITHUB_CONFIG } from "./config.ts"

export interface ActionsConfigParams {
  readonly accountId: string
  readonly apiTokenValue: Output.Output<Redacted.Redacted>
  readonly demoBaseUrl: Output.Output<string>
  readonly demoBucketName: Output.Output<string>
}

// GitHub Rulesets and BranchProtection return HTTP 403 on private repos without GitHub Pro; add them opt-in per repo.
export const provisionActionsConfig = Effect.fn("infra.github.syncGitHubConfig")(function* (
  params: ActionsConfigParams,
) {
  const target = {
    owner: GITHUB_CONFIG.owner,
    repository: GITHUB_CONFIG.repository,
  }

  yield* GitHub.Secret("CloudflareApiToken", {
    ...target,
    name: "CLOUDFLARE_API_TOKEN",
    value: params.apiTokenValue,
  }).pipe(RemovalPolicy.retain())

  yield* GitHub.Secret("CloudflareAccountId", {
    ...target,
    name: "CLOUDFLARE_ACCOUNT_ID",
    value: Redacted.make(params.accountId),
  }).pipe(RemovalPolicy.retain())

  yield* GitHub.Variable("DemoBucket", {
    ...target,
    name: "DEMO_BUCKET",
    value: params.demoBucketName,
  }).pipe(RemovalPolicy.retain())

  yield* GitHub.Variable("DemoBaseUrl", {
    ...target,
    name: "DEMO_BASE_URL",
    value: params.demoBaseUrl,
  }).pipe(RemovalPolicy.retain())
})
