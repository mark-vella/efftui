import { Crypto, Effect } from "effect"
import { Hex } from "effect/encoding"

import { Sha256 } from "./github/schema.ts"

export const sha256 = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const crypto = yield* Crypto.Crypto
  const digest = yield* crypto.digest("SHA-256", bytes)

  return Sha256.make(Hex.encode(digest))
})
