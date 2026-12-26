import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { clientsRoutes } from "@efftui/clients/routes.ts"
import { debugRoutes } from "@efftui/debug/routes.ts"
import { metricsRoutes } from "@efftui/metrics/routes.ts"
import { tracerRoutes } from "@efftui/tracer/routes.ts"

import { SurfaceId } from "./surfaces.ts"

export type ViewId = typeof ViewId.Type

export const ViewId = Schema.Literals(["list", "tree", "operations", "heatmap", "waterfall", "flame", "charts"])

export type View = {
  readonly title: string
}

export const views = {
  list: { title: "List" },
  tree: { title: "Tree" },
  operations: { title: "Operations" },
  heatmap: { title: "Heatmap" },
  waterfall: { title: "Waterfall" },
  flame: { title: "Flame" },
  charts: { title: "Charts" },
} as const satisfies Record.ReadonlyRecord<ViewId, View>

export const surfaceViews = {
  ...clientsRoutes,
  ...tracerRoutes,
  ...metricsRoutes,
  ...debugRoutes,
} as const satisfies Record.ReadonlyRecord<SurfaceId, Array.NonEmptyReadonlyArray<ViewId>>

export type ViewOf<S extends SurfaceId> = (typeof surfaceViews)[S][number]

export type ShownView = { readonly [S in SurfaceId]: { readonly surface: S; readonly view: ViewOf<S> } }[SurfaceId]

export type CurrentViews = { readonly [S in SurfaceId]: ViewOf<S> }

export const viewsOf = (surface: SurfaceId): Array.NonEmptyReadonlyArray<ViewId> => surfaceViews[surface]

const isCurrentViews = (current: Record.ReadonlyRecord<SurfaceId, ViewId>): current is CurrentViews =>
  Record.every(current, (view, surface) => Array.contains(viewsOf(surface), view))

export const CurrentViews = Schema.Record(SurfaceId, ViewId).pipe(Schema.refine(isCurrentViews))

export const defaultViews = Function.pipe(
  Record.map(surfaceViews, Array.headNonEmpty),
  Schema.decodeResult(CurrentViews),
  Result.getOrThrow,
)

export const withView: {
  (surface: SurfaceId, view: ViewId): (current: CurrentViews) => Option.Option<CurrentViews>
  (current: CurrentViews, surface: SurfaceId, view: ViewId): Option.Option<CurrentViews>
} = Function.dual(3, (current: CurrentViews, surface: SurfaceId, view: ViewId) =>
  Option.liftPredicate(Record.set(current, surface, view), isCurrentViews),
)

export const switchesViews = (surface: SurfaceId) => viewsOf(surface).length > 1
