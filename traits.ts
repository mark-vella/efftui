import { OpenRouterClient, OpenRouterDecisionModel, OpenRouterLanguageModel } from "@effect/ai-openrouter"
import { Config, Layer } from "effect"
import type { TraitsConfig } from "traits"

const layerClient = OpenRouterClient.layerConfig({
  apiKey: Config.Redacted("OPENROUTER_API_KEY")
})

/**
 * Read by the Traits CLI (`bun x traits`), not a public API.
 * @internal
 */
export default {
  excludes: ["bun.lock", "licenses/**", "repos/**", "tools/oxlint/anti-slop/**"],
  layerDecisionModel: OpenRouterDecisionModel.layer({
    config: { provider: { zdr: true } },
    model: "nace-ai/drex-max"
  }).pipe(Layer.provide(layerClient)),
  layerLanguageModel: OpenRouterLanguageModel.layer({
    config: {
      provider: { zdr: true },
      reasoning: { effort: "low" },
      strictJsonSchema: true
    },
    model: "z-ai/glm-5.3-flash"
  }).pipe(Layer.provide(layerClient))
} satisfies TraitsConfig
