import * as Effect from "effect/Effect"
import * as Digest from "effect/crypto/Digest"
import * as Hex from "effect/encoding/Hex"

import { Sha256 } from "./github/schema.ts"

export const sha256 = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const crypto = yield* Digest.Digest
  const digest = yield* crypto.digest(Digest.sha256, bytes)

  return Sha256.make(Hex.encode(digest))
})
