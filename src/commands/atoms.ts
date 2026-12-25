import { appRuntime } from "@efftui/app/runtime.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { commandsMachine } from "./machine.ts"

export const commands = createActorAtoms(appRuntime, commandsMachine)

export const noticeAtom = commands.select((snapshot) => snapshot.context.notice)
