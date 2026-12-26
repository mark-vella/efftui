import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import * as Stream from "effect/Stream"
import * as Atom from "effect/reactivity/Atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { clientsMachine } from "./machine.ts"

export const clients = createActorAtoms(appRuntime, clientsMachine)

export const serverAtom = clients.select((snapshot) => snapshot.context.server)

export const clientCountAtom = clients.select((snapshot) => snapshot.context.clients.length)

export const activeClientAtom = clients.select(({ context }) =>
  Option.flatMap(context.active, (id) => Array.findFirst(context.clients, (client) => client.id === id)),
)

export const clientsPaneAtom = clients.select((snapshot) => snapshot.context)

export const nowAtom = Atom.make(Stream.fromEffectSchedule(DateTime.now, Schedule.spaced("1 second")))
