import * as Schema from "effect/Schema"

export type ListMeta = typeof ListMeta.Type

/**
 * How a list was cut. `total` counts the retained items that match the request's filter, on every page of a paged
 * list; `returned` counts the items sent. The list is `truncated` when it stopped before its last item, because of
 * `limit` or because the encoded response reached its byte budget (`byteBudgetReached`). `clippedValues` counts the
 * long text values shortened in the items sent.
 */
export const ListMeta = Schema.Struct({
  limit: Schema.Int,
  total: Schema.Int,
  returned: Schema.Int,
  truncated: Schema.Boolean,
  byteBudgetReached: Schema.Boolean,
  clippedValues: Schema.Int,
})
