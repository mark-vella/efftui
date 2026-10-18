# Debug a running program

Debugging uses the runtime's inspector, not the DevTools server.

```sh
bun --inspect=127.0.0.1:6499/my-app src/main.ts
node --inspect src/main.ts
```

1. Press `ctrl+x d a` and paste the `ws://` URL the runtime printed.
2. Pause the program: a `debugger` statement, `ctrl+x d p`, or a defect while pause on defects is on. `ctrl+x d e`
   turns it on or off whenever a program is attached, running or paused; a press while the setting is still being
   read takes effect once it is read.
3. Effect Context, Span Stack, Fibers and Breakpoints fill in (`ctrl+x p x`, `p s`, `p f`, `p b`). Each opens with
   the same notice: why the program paused, and where a defect was raised when one did. `tab` moves to the details of
   the selected row, where `j`/`k` move a line cursor and `y` copies that line's whole value.
   - Context lists the paused fiber's services; details give the key, the value whole and the current fiber.
   - Stack lists its spans innermost first; details give the location, span and trace IDs and the frame's position.
     At a defect pause the dying fiber's own spans have ended, so the first frame is the innermost one still open.
   - Fibers lists the fibers the debugger has seen run since it attached, and their children, starting on the
     current fiber. `x` interrupts the selected fiber and `o` opens its span's source location.
   - Breakpoints holds pause on defects and the defect value revealed at the pause.
4. `ctrl+x d d` detaches.

The debug sections follow the attached inspector session, not the active DevTools client.

`ctrl+x d g` allows or blocks agent debugger control, which is off when the TUI starts. While it is off, an agent's
attach and lease requests are refused with `AgentControlDisabled`. Turning it off while an agent holds the debugger
detaches it. A headless session has it on only when started with `efftui serve --agent-control`.

Demo: `bun --inspect=127.0.0.1:6531/demo src/demo/debuggee.ts`, then attach to `ws://127.0.0.1:6531/demo`.
