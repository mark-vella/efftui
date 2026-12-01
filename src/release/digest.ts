import { Effect } from "effect"
import { Digest } from "effect/crypto"
import { Hex } from "effect/encoding"

import { Sha256 } from "./github/schema.ts"

export const sha256 = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const crypto = yield* Digest.Digest
  const digest = yield* crypto.digest(Digest.sha256, bytes)

  return Sha256.make(Hex.encode(digest))
})
