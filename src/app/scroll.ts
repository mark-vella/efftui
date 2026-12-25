import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Schema from "effect/Schema"

export type Viewport = typeof Viewport.Type

export const Viewport = Schema.Struct({ columns: Schema.Int, rows: Schema.Int })

type ListView = { readonly selectedIndex: number; readonly rowCount: number; readonly viewportRows: number }

/**
 * The first row to show so the row at `selectedIndex` stays in a viewport of
 * `viewportRows`, moving `scrollTop` only as far as that needs.
 */
export const scrollTopFor: {
  (list: ListView): (scrollTop: number) => number
  (scrollTop: number, list: ListView): number
} = Function.dual(2, (scrollTop: number, list: ListView) => {
  const { selectedIndex, rowCount, viewportRows } = list
  const visible = Number.max(viewportRows, 1)
  const withinRows = Number.clamp(scrollTop, { minimum: 0, maximum: Number.max(rowCount - visible, 0) })

  return Number.clamp(withinRows, { minimum: Number.max(selectedIndex - visible + 1, 0), maximum: selectedIndex })
})
