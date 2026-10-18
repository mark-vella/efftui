# Drive the session from the shell

A session (clients, spans, metrics and the debugger) is served over HTTP to coding agents and scripts by
`efftui serve`, or inside `efftui --embedded` while that TUI runs. Read, write and lifecycle commands print one JSON
result line on stdout and exit 0. HTTP commands print the API's body. `url` and `session stop` print locally built results
(`SessionLocation` and `SessionStopped`, whose variants are `Stopped` and `NotRunning`); `session restart` prints the
fresh session's info. Commands whose routes answer `204 No Content` print nothing, and `events` stays open and prints
one event per line. Typed failures print JSON with a `_tag` on stdout, their message on stderr, and exit 1.
`efftui serve` is a foreground collector, not a one-shot command.

```sh
efftui serve [--port <port>] [--agent-control]
efftui url | info | session [status | stop | restart]
efftui clients [select <id>]
efftui spans [<spanId>] [--limit N] [--client <id>]
efftui metrics [--refresh] [--client <id>] [--history <key>]
efftui polling [--interval <ms>] [--pause | --resume]
efftui export
efftui events [--topics clients,metrics,polling,debugger,spans,ingest]
efftui debugger [state | context | span-stack | fibers | reveal | object <id>]
efftui debugger attach <url> | detach | pause | resume | interrupt <fiberId> | pause-on-defects on|off
```

Every agent command also takes `--port <port>`, `--session <port>`, `--adopt` and `--agent <name>`, described below.

- **Which session.** A session is keyed by its DevTools port: `--port`, else `server.port`. Its record,
  `$XDG_STATE_HOME/efftui/sessions/<port>.json` (mode 0600), holds the API URL, the password, the working directory it
  started in and its log file. The record is removed when its session stops; one a crash leaves behind is stale, and
  the next command that resolves or ensures a session replaces it. `session status` and `session stop` never start a
  replacement; `session restart` starts one only after its stop succeeds.
- **Starting.** Agent commands that resolve or ensure a session start one when none is live on its port. They run
  `efftui serve --port <port>` detached in the working directory, wait up to 15 s for the DevTools listener, and
  print `efftui: started session <pid> on port <port>; its log is <path>` on stderr. Concurrent commands share one
  session. `session status` never starts one and fails with `NoSession` instead; `session stop` also never starts one.
  When the listener cannot open the port, for example because the VS Code extension holds it, the command fails with
  `IngestUnavailable` and the session stays up.
- **`efftui serve`.** Runs the session in the foreground, logs to `$XDG_STATE_HOME/efftui/log/serve.log`, and exits 0
  after a clean stop on SIGINT or SIGTERM. Started while another efftui session answers on the port, it exits 0 at
  once and leaves that session running.
- **Stop and restart.** `session stop` sends SIGTERM, then SIGKILL after 10 s, and prints `Stopped`, with
  `forced: true` when it needed SIGKILL, or `NotRunning` (exit 0) when none runs. A stale record is removed without
  starting anything. A headless `efftui serve` session reports its clean-stop outcome and writes one export when it
  holds spans; a failed export is `SessionStopFailed` and exit 1. `session restart` starts a fresh session with a new
  id only after its stop succeeds. Stopping a session inside `efftui --embedded` ends that TUI (exit 130), exports
  nothing, and returns `SessionStopUnconfirmed` (exit 1); `session restart` then starts no replacement. To preserve
  the embedded TUI's telemetry, run `efftui export` before stopping it; `ctrl+x e` does the same. Stopping the session
  a client-mode TUI shows ends the session; the TUI stays open with its reconnect banner.
- **Versions and hangs.** A session another efftui version started is reused, with a warning on stderr and in the
  TUI status line. If its snapshot or event protocol cannot be decoded, the TUI exits promptly with
  `Remote.SessionIncompatible`, naming both versions and the API URL. Run `efftui session restart` to replace it;
  incompatibility never stops or restarts the session automatically. A CLI write whose response cannot be decoded
  exits 1 with `Cli.WriteOutcomeUnknown`: the write may have been applied. Read the session before retrying;
  writes are never retried automatically. A session that times out three probes in a row is stopped and replaced by the next
  command that resolves or ensures a session, with a warning on stderr. `session status` and `session stop` never
  start a replacement; `session restart` starts one only after its stop succeeds.
- **The TUI.** `efftui` starts the session on its port when none is live, as commands that resolve or ensure a session
  do, then shows that session through its API. `session status` and `session stop` never start a session. A session whose
  listener failed, for example because the VS Code extension holds the port, is shown too, with `Failed` in the Clients pane. Quitting leaves the session collecting and prints
  `session <pid> still collecting at <apiUrl>`; stop it with `efftui session stop`. A session another efftui version
  runs is named in the status line. While the connection to the session is lost, a banner over the top of the panes
  says why and counts the reconnect attempts; each attempt rereads the session record, so a restarted session is
  found again. The TUI's debugger lease lasts while its event stream is open, and 10 s more for a reconnect; quitting
  releases it at once, which detaches. `efftui --embedded` runs the session inside the TUI instead, ending when the TUI
  quits. The TUI can read a session from any directory. If the session's starting directory does not contain the
  TUI's working directory, the status line says `read-only` and shows `efftui --adopt`; a write reports the refusal
  in the command notice without sending a request. `efftui --adopt` allows writes, and `efftui --session <port>` picks
  and adopts that session. The directory rule is checked again when a restarted session is found. `--embedded`
  always owns its session.
- **Which directory.** Reads work from any directory; from outside the session's directory they print a
  `cwdMatch: false` notice on stderr. Writes (`clients select`, `polling` changes, `export`, `session stop` and
  `restart`, and the debugger verbs) from outside it fail with `SessionNotAdopted` unless you pass `--adopt` or
  `--session <port>`.
- **Who.** The CLI acts as `agent:<name>`, from `--agent`, else `EFFTUI_AGENT`, else `cli`. Shared writes and the
  debugger log that name.
- **Generations.** `debugger object`, `pause`, `resume`, `interrupt` and `pause-on-defects` take
  `--attachment-generation <n>` and `--pause-generation <n>`: the attachment and the pause the command is meant for,
  as an earlier `efftui debugger` read reported them. They default to the current ones. `object` checks the pause;
  `pause`, `resume` and `pause-on-defects` check the attachment; `interrupt` checks both. When a checked generation no
  longer matches, the command fails with `StaleState` and does nothing. The flag a command does not check is accepted
  and has no effect.
- **The debugger lease.** One consumer controls the debugger at a time. `debugger attach` takes the lease and keeps its
  token in an immutable 0600 file under `$XDG_STATE_HOME/efftui/leases/<instanceId>/<consumer>/<token-digest>.json`, so `debugger pause` in a
  later process holds it too. `detach` gives it back and removes the file. An agent that sends nothing carrying the
  lease for `debugger.agentIdleTimeout` seconds is detached.
- **Follow changes.** `efftui events` follows `GET /api/events` and prints one JSON event per stdout line. Each
  connection starts with `session.snapshot` at `seq: 0`, then change events and a heartbeat every 10 seconds. Every
  event has `instanceId` and a per-connection `seq`. State changes also carry a source-owned `revision`,
  committed atomically with that projection's value. These revisions are independent for clients, ingest, poller and
  debugger, and distinct from the session's shared-write attribution revision. The snapshot carries their current
  `revisions`. Both `polling.updated` and `metrics.frame` carry the coherent `polling` and `metrics` state from one
  poller transition, including selection generation, sample identity and resets. Writes to those projections answer
  with the projection and `instanceId`; apply them and events through one per-projection watermark, reset for a new
  instance. `--topics` accepts a nonempty comma list of `clients`, `metrics`,
  `polling`, `debugger`, `spans` and `ingest`; snapshot, heartbeat and resync events always arrive. Span changes are
  invalidations, so fetch the span reads for their bodies. Reconnect notices go to stderr. After a disconnect or 30
  seconds without response bytes, it waits one second and reconnects with a fresh snapshot. `resync.required` means
  the reader exceeded its bounded queue; rebuild from the next snapshot, which is requested immediately. This feed
  can drop telemetry. It starts a session when none is live. If that session is gone before the first event, the
  command exits 1 with `NoSession`; after that it keeps retrying and starts no other.
- **Plain HTTP.** HTTP Basic, user `efftui`, the password from the record; the API listens on its own loopback port and
  serves OpenAPI at `/openapi.json`:

  ```sh
  record=$(efftui url | jq -r .record)
  curl -s -u "efftui:$(jq -r .password "$record")" "$(jq -r .apiUrl "$record")/api/metrics"
  curl -sN -u "efftui:$(jq -r .password "$record")" "$(jq -r .apiUrl "$record")/api/events?topics=metrics,debugger"
  ```

The npm package ships an agent skill, `skills/efftui/SKILL.md`, that teaches a coding agent these commands, the lease
rules, starting and stopping a session, and the log format.
