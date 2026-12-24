import * as Alchemy from "alchemy"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import * as Cloudflare from "@alchemy.run/cloudflare"

export const githubStackState = Alchemy.ALCHEMY_DEV.pipe(
  Effect.orDie,
  Effect.map((isDev) => (isDev ? Alchemy.localState() : Cloudflare.state())),
  Layer.unwrap,
)
