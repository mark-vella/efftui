import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Atom from "effect/reactivity/Atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import type { ClientsView } from "@efftui/devtools/domain.ts"

import { ServerView, toServerView } from "./server-view.ts"

const noClients: ClientsView = { clients: [], active: Option.none() }

export const serverAtom = appRuntime.atom(
  DevToolsClients.pipe(
    Effect.map((clients) => Stream.map(clients.status, toServerView)),
    Stream.unwrap,
  ),
  { initialValue: ServerView.cases.Initializing.make({}) },
)

const clientsAtom = appRuntime.atom(
  DevToolsClients.pipe(
    Effect.map((devToolsClients) => devToolsClients.clients),
    Stream.unwrap,
  ),
  { initialValue: noClients },
)

export const clientCountAtom = Atom.map(
  clientsAtom,
  AsyncResult.map((view) => view.clients.length),
)

export const activeClientAtom = Atom.map(
  clientsAtom,
  AsyncResult.map((view) =>
    Option.flatMap(view.active, (id) => Array.findFirst(view.clients, (client) => client.id === id)),
  ),
)
