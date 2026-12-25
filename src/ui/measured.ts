import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import * as Mount from "effect/ui/Mount"

import type { Viewport } from "@efftui/app/scroll.ts"
import type { BoxRenderable } from "@opentui/core"

/** Reports the cells an element covers once it is laid out, and again after each change. */
export const Measure = Mount.makeStream("Measure", {}, (node: BoxRenderable) =>
  Stream.callback<Viewport>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const report = () => Queue.offerUnsafe(queue, { columns: node.width, rows: node.height })

        node.onSizeChange = report

        // The layout may have run before this mount, and then no change follows.
        if (node.width > 0 && node.height > 0) {
          report()
        }
      }),
      () =>
        Effect.sync(() => {
          node.onSizeChange = undefined
        }),
    ),
  ),
)
