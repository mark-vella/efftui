# Connect an Effect v4 app

1. Run `efftui`. It starts a session when none is live and opens the TUI on it.
2. Check that the Clients pane says `Server listening on port 34437` (`127.0.0.1:34437`). If ingestion is Stopped,
   press `s` on the Clients pane to start it. A Failed listener needs its port freed before you retry with `s`.
3. Start your app with the DevTools layer:

```ts
import { Effect } from "effect"
import { DevTools } from "effect/devtools"

import { BunRuntime } from "@effect/platform-bun"

program.pipe(Effect.provide(DevTools.layer("ws://localhost:34437?name=my-app")), BunRuntime.runMain)
```

With `efftui --embedded`, start ingestion manually with `s` on the Clients pane, or `ctrl+x s s`, then wait for
Listening before starting your app.

Without the TUI, `efftui serve` collects on the same port and listens at once. Agent commands that resolve or ensure a
session start a headless one when none is live; `session status` and `session stop` never start one, and
`session restart` starts one only after its stop succeeds (see
[Drive the session from the shell](./session-cli.md)).

Start the TUI, or the session, first. The DevTools client connects once, when its layer starts, and does not
reconnect. `DevTools.layer` needs a global `WebSocket`, which Bun and Node 22+ provide. `?name=` is the name the Clients
pane shows. To try it, run `bun src/demo/app.ts`, or `bun src/demo/large-trace.ts` for about 10,000 spans. Run
`bun src/demo/showcase.ts` for a busier app with concurrent, varied spans and metrics (`DEVTOOLS_URL` picks the
server).

On Bun with effect 4.2.2, an app that ends many spans at once can stop sending and hang when it exits.
[Limitations](./limitations.md) says when, and how to avoid it.
