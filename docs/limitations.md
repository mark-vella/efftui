# Limitations

- **Effect v4 wire only.** The server speaks the `effect/devtools` protocol of Effect v4. An Effect v3 app
  (`@effect/experimental` DevTools) connects, but its first finished span or metrics snapshot fails to decode and
  closes the connection.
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
