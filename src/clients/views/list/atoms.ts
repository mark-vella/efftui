import * as DateTime from "effect/DateTime"
import * as Schedule from "effect/Schedule"
import * as Stream from "effect/Stream"
import * as Atom from "effect/reactivity/Atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { clientsMachine } from "./machine.ts"

export const clients = createActorAtoms(appRuntime, clientsMachine)

export const clientsPaneAtom = clients.select((snapshot) => snapshot.context)

export const nowAtom = Atom.make(Stream.fromEffectSchedule(DateTime.now, Schedule.spaced("1 second")))
