import * as Atom from "effect/reactivity/Atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { factsOf, metricsMachine } from "./machine.ts"
import type { ViewCommand } from "./machine.ts"

export const metricsSection = createActorAtoms(appRuntime, metricsMachine)

export const metricsFactsAtom = metricsSection.select(({ context }) => factsOf(context))

export const metricsCommands = Atom.writable(
  (get) => get(metricsSection.send),
  (ctx, command: ViewCommand) => ctx.set(metricsSection.send, { type: "VIEW.COMMAND", command }),
)
