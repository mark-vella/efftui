import { BunServices } from "@effect/platform-bun"
import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"

/** The platform services a `Release` layer is built from in tests: Bun's, plus a real HTTP client. */
export const releaseServices = Layer.mergeAll(BunServices.layer, FetchHttpClient.layer)
