import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export type TraceScope = typeof TraceScope.Type

/** `AllTraces` lays every root on one time axis, as the extension's Extended Tracer does. */
export const TraceScope = Schema.TaggedUnion({
  AllTraces: {},
  Trace: { rootId: Schema.String },
})

export const scopeRoot = (scope: TraceScope): Option.Option<string> =>
  TraceScope.match(scope, { AllTraces: () => Option.none(), Trace: (trace) => Option.some(trace.rootId) })
