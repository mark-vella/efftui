import * as Config from "effect/Config"
import * as Layer from "effect/Layer"
import type { TraitsConfig } from "traits"

import { OpenRouterClient, OpenRouterDecisionModel, OpenRouterLanguageModel } from "@effect/ai-openrouter"

const layerClient = OpenRouterClient.layerConfig({
  apiKey: Config.Redacted("OPENROUTER_API_KEY"),
})

/**
 * Read by the Traits CLI (`bun x traits`), not a public API.
 * @internal
 */
export default {
  excludes: ["bun.lock", "licenses/**", "repos/**", "tools/gate/**", "tools/oxlint/**"],
  layerDecisionModel: OpenRouterDecisionModel.layer({
    config: { provider: { zdr: true } },
    model: "perplexity/pplx-decider-v1.3:free",
  }).pipe(Layer.provide(layerClient)),
  layerLanguageModel: OpenRouterLanguageModel.layer({
    config: {
      provider: { zdr: true },
      reasoning: { effort: "low" },
      strictJsonSchema: true,
    },
    model: "z-ai/glm-5.3-flash",
  }).pipe(Layer.provide(layerClient)),
} satisfies TraitsConfig
