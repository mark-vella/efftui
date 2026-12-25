import type * as Atom from "effect/reactivity/Atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import type { SurfaceId } from "@efftui/app/surfaces.ts"
import type { ViewId, ViewOf } from "@efftui/app/views.ts"
import { flame } from "@efftui/tracer/views/flame/atoms.ts"
import { heatmap } from "@efftui/tracer/views/heatmap/atoms.ts"
import { timeline } from "@efftui/tracer/views/waterfall/atoms.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { commandsMachine } from "./machine.ts"

export const commands = createActorAtoms(appRuntime, commandsMachine)

export const noticeAtom = commands.select((snapshot) => snapshot.context.notice)

export type SelectionCommand = { readonly type: "VALUE.COPY" } | { readonly type: "LOCATION.REVEAL" }

/** The views a machine still answers for. A command for any other view goes to its component through `KeyCommands`. */
type MachineView<S extends SurfaceId> = S extends "tracer" ? Exclude<ViewOf<S>, "tree" | "operations"> : never

type SelectionOwner = Atom.Writable<unknown, SelectionCommand>

export const selectionOwners: Record<SurfaceId, Partial<Record<ViewId, SelectionOwner>>> = {
  clients: {},
  tracer: {
    heatmap: heatmap.send,
    waterfall: timeline.send,
    flame: flame.send,
  },
  metrics: {},
  context: {},
  "span-stack": {},
  fibers: {},
  breakpoints: {},
} satisfies { readonly [S in SurfaceId]: Record<MachineView<S>, SelectionOwner> }

export type DetailsScroll = { readonly type: "DETAILS.SCROLL_DOWN" } | { readonly type: "DETAILS.SCROLL_UP" }

type DetailsOwner = Atom.Writable<unknown, DetailsScroll>

export const detailsOwners: Record<SurfaceId, Partial<Record<ViewId, DetailsOwner>>> = {
  clients: {},
  tracer: {
    heatmap: heatmap.send,
    waterfall: timeline.send,
    flame: flame.send,
  },
  metrics: {},
  context: {},
  "span-stack": {},
  fibers: {},
  breakpoints: {},
} satisfies { readonly [S in SurfaceId]: Partial<Record<ViewOf<S>, DetailsOwner>> }

export type DetailsCopy = { readonly type: "DETAILS.COPY" }

type DetailsCopyOwner = Atom.Writable<unknown, DetailsCopy>

export const detailsCopyOwners: Record<SurfaceId, Partial<Record<ViewId, DetailsCopyOwner>>> = {
  clients: {},
  tracer: { waterfall: timeline.send },
  metrics: {},
  context: {},
  "span-stack": {},
  fibers: {},
  breakpoints: {},
} satisfies { readonly [S in SurfaceId]: Partial<Record<ViewOf<S>, DetailsCopyOwner>> }
