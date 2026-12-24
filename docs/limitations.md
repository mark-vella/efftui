# Limitations

- **Effect v4 wire only.** The server speaks the `effect/devtools` protocol of Effect v4. An Effect v3 app
  (`@effect/experimental` DevTools) connects, but its first finished span or metrics snapshot fails to decode and
  closes the connection.
- **Bursts of spans from a Bun app on effect 4.2.2.** `DevTools.layer` can stop sending for good if the app writes
  while more than 64 KiB is still waiting to go out. It is intermittent: in our tests a few thousand small spans ended
  in one go were usually enough. efftui keeps the spans that arrived and gets nothing after them, and the app can hang
  when it exits, even on SIGTERM. Node apps are not affected. To avoid it, connect through the `ws` client built into
  Bun (add `@types/ws` for its types):

  ```ts
  import { Layer } from "effect"
  import { DevTools } from "effect/devtools"
  import { Socket } from "effect/socket"
  import { WebSocket } from "ws"

  const devTools = DevTools.layerWebSocket("ws://localhost:34437?name=my-app").pipe(
    Layer.provide(Layer.succeed(Socket.WebSocketConstructor, (url) => new WebSocket(url))),
  )
  ```

- **Pauses at about 50,000 spans.** With about 50,000 spans retained, the TUI stalls for about 90-150 ms about once a
  second. These are JavaScriptCore garbage collections started by Bun's one-second GC timer, not the TUI's own work.
  `BUN_GC_TIMER_DISABLE=1 bun run start` stops them.
- **Bun 1.4.2 inspector**, measured while building the debug panes:
  - A paused Bun program does not answer a second debugger. The attach times out with "another debugger may be holding
    it paused".
  - Another debugger that connects to the same Bun program and disconnects can stop its pauses without an error.
  - Pause lines in TypeScript are transpiled line numbers, shown as "(transpiled line)".
  - After several attach and detach cycles, Bun's inspector can exit the program with code 0. A raw WebSocket alone
    reproduces this.
