import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { BunCrypto, BunRuntime, BunServices } from "@effect/platform-bun"
import { forgetLease, storeLease } from "@efftui/cli/lease-file.ts"
import { LeaseToken } from "@efftui/debugger/domain.ts"
import { SessionRecord } from "@efftui/server/record.ts"

const decodeRecord = Schema.decodeEffect(Schema.fromJsonString(SessionRecord))

const program = Effect.gen(function* () {
  const encoded = yield* Config.String("EFFTUI_TEST_RECORD")
  const record = yield* decodeRecord(encoded)
  const prefix = yield* Config.String("EFFTUI_TEST_PREFIX")
  const mode = yield* Config.String("EFFTUI_TEST_MODE")
  const consumer = { kind: "agent", name: "writer" } as const

  yield* Effect.forEach(
    Array.range(0, 39),
    Effect.fnUntraced(function* (index) {
      if (mode === "cleanup") {
        yield* forgetLease(record, consumer, LeaseToken.make("old"))
      } else {
        yield* storeLease(record, consumer, LeaseToken.make(`${prefix}-${index}`))
      }

      yield* Console.log(index)
    }),
    { concurrency: 1, discard: true },
  )
}).pipe(Effect.provide([BunServices.layer, BunCrypto.layer]))

BunRuntime.runMain(program)
