import * as Layer from "effect/Layer"
import * as FetchHttpClient from "effect/http/FetchHttpClient"

import { BunCrypto, BunServices } from "@effect/platform-bun"

/** The platform services a `Release` layer is built from in tests: Bun's, plus a real HTTP client. */
export const releaseServices = Layer.mergeAll(BunServices.layer, BunCrypto.layer, FetchHttpClient.layer)
