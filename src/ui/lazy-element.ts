import * as Predicate from "effect/Predicate"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"

/**
 * Draws an element for a box, and keeps it until one of `args` is another value. Each argument is compared with `===`,
 * so an object built on every render draws the element every time.
 */
export const lazyElement = <Msg, A extends ReadonlyArray<unknown>>(
  h: OpenTui.H<Msg>,
  draw: (h: OpenTui.H<Msg>, ...args: A) => OpenTui.NoTextContent<Msg>,
  ...args: A
) => {
  const node = h.lazy(draw, ...args)

  // `h.lazy` is typed to return bare text too, which a box refuses and `draw` cannot return.
  return Predicate.isTagged(node, "Text") ? undefined : node
}
