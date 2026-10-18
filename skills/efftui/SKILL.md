---
name: efftui
description: Start, read and drive an efftui session from the shell. Use when an Effect v4 app sends DevTools telemetry to efftui and you need its connected clients, spans, metrics or debugger state as JSON, want to pause, inspect and resume a program started with --inspect, or need efftui's session log. Read, write and lifecycle commands return JSON, with no-output and stream exceptions; typed failures exit non-zero. `efftui serve` is a foreground collector.
---

# efftui

efftui collects Effect DevTools telemetry (spans, metrics) from Effect v4 apps and holds a debugger attachment to a
program started with `--inspect`. The session runs with no terminal as `efftui serve`, or inside
`efftui --embedded`. You read and drive the same session from the shell. Commands that resolve or ensure a session
start a headless one when none runs; `session status` and `session stop` never start one, and `session restart` starts one only
after its stop succeeds. `efftui events` follows changes as JSON lines over a persistent connection.

## Output contract

- **Success.** Read, write and lifecycle commands print one JSON result line on stdout and exit 0. HTTP commands
  print the API's body. `url` prints a locally built `SessionLocation`; `session stop` prints a locally built
  `SessionStopped` (`Stopped` or `NotRunning`); `session restart` prints the fresh session's info. A command whose
  route answers `204 No Content` (debugger `pause`, `resume`, `detach`, `interrupt`, `pause-on-defects`) prints nothing.
  `events` stays open and prints one event per line. `efftui serve` is a foreground collector, not a one-shot command.
- **Failure.** One line of JSON on stdout with a `_tag` naming the failure, a one-line message on stderr starting with
  `efftui:`, and exit 1. Branch on `_tag`, never on the message.
- **Notices.** A line on stderr that does not change the outcome, such as starting a session, or reading a session
  that another directory started.

```sh
efftui info | jq -r .ingestStatus._tag
efftui spans --limit 5 | jq -r '.roots[] | "\(.spanId) \(.name) \(.state._tag)"'
```

## Find or start the session

A session is keyed by its DevTools port: 34437 by default, or `server.port` from `$XDG_CONFIG_HOME/efftui/config.json`.
Its record, `$XDG_STATE_HOME/efftui/sessions/<port>.json` (mode 0600), holds everything needed to reach it.

```sh
efftui info              # GET /api/info: id, pid, version, apiUrl, devtoolsUrl, cwd, ingestStatus
efftui url               # where the API listens, and the paths of the record and the log
efftui session           # GET /api/session: info, clients, polling, debugger, last shared write, cwdMatch
```

Every command takes `--port <port>` for a session on another port.

- **Starting.** Agent commands that resolve or ensure a session start one when none is live on its port. They run
  `efftui serve --port <port>` detached in your working directory, wait up to 15 s for its DevTools listener, and
  print `efftui: started session <pid> on port <port>; its log is <path>` on stderr. Commands run at the same time
  share one session. The session's `cwd` is your directory, so you can change it, and it runs until
  `efftui session stop`.
- `efftui session status` and `efftui session stop` never start one. Status fails with `NoSession` and
  `"record":"Missing"` when nothing is registered on the port; `"record":"Stale"` means the record's session no
  longer answers as itself. Stop returns `NotRunning` (exit 0) when none runs, and removes a stale record without
  starting anything. `efftui session restart` starts a fresh session only after its stop succeeds.
- **Start failures.** `IngestUnavailable` with a `reason` such as `AddressInUse`: the session started but its DevTools
  listener could not open the port, often because the VS Code extension holds it. The session stays up. Free the port
  and run `efftui session restart`. `EnsureTimedOut`: no session was ready within 15 s. `ServeFailed`: the
  `efftui serve` could not be started or ended before it was ready. Both name the log path, which may explain the
  failure; a failed spawn writes no log entry. `StateUnavailable`: efftui could not use its state directory.
  `StartLock.Held`: another starter held the port's start lock for 10 s; retry.
  `StartLock.Unavailable`: the lock file could not be used.
- **Another version.** A session another efftui version started is reused with a warning on stderr, and in the TUI
  status line. The stderr notice is `efftui: session <pid> runs efftui <version>; efftui session restart replaces it`.
  An undecodable snapshot or event protocol ends the TUI promptly with `Remote.SessionIncompatible`, naming both
  versions and the API URL. Run `efftui session restart` to replace it explicitly. Incompatibility never stops or
  restarts the session automatically.
- **Unreadable write response.** `Cli.WriteOutcomeUnknown` and exit 1 mean the session answered with a response this
  efftui cannot read and the write may have been applied. Read the session before retrying. Writes are never retried
  automatically; `efftui session restart` replaces a session that speaks an incompatible protocol.
- **Hung.** A session that times out three probes in a row is stopped and replaced by the next command that resolves
  or ensures a session, with a warning on stderr. `session status` and `session stop` never start a replacement;
  `session restart` starts one only after its stop succeeds.
- **The owner's TUI.** `efftui` shows the session on its port, starting it when none runs, so the owner and you
  read and write the same session. When the owner quits the TUI, the session keeps collecting, and the TUI's debugger
  lease is released, which detaches the debugger. While the TUI is open it may hold the debugger lease; your lease
  requests then get `LeaseHeld` naming `tui`. From outside the session's starting directory, the TUI reads it with
  `read-only` and `efftui --adopt` in the status line and refuses writes with a command notice before any HTTP
  request. `efftui --adopt` allows writes; `efftui --session <port>` picks and adopts that session. A restarted
  session is checked again. `efftui --embedded` runs its own session inside the TUI and ends it on quit.
- `SessionNotReady` from `efftui info` carries the session's info: the session is up but its DevTools listener is not
  `Listening` (`Stopped`, `Starting`, or `Failed` with a reason such as `AddressInUse`, when the VS Code extension holds
  the port). `efftui session` still succeeds and shows the same `ingestStatus`.

**Start the session before the app.** `efftui info` starts it. A stock Effect app (`DevTools.layer(...)`) connects
once, when its layer starts, and never reconnects. An app started before the session, or left running when the session
stopped, sends nothing until it is restarted. If `efftui clients` lacks the app you expect, restart the app.

## Stop or restart the session

```sh
efftui session stop      # SIGTERM, then SIGKILL after 10 s
efftui session restart   # stop it, start a fresh one on the same port, print its info (a new id)
```

- `Stopped` names the session's `id` and `pid`. `forced: true` says it outlived SIGTERM and was killed.
  `NotRunning`: nothing answered on the port, and a stale record is removed.
- A headless `efftui serve` session reports its clean-stop outcome and writes one export of its spans and metrics
  when it holds spans. A failed export is `SessionStopFailed` with `kind` and `reason`, and exit 1; the session is
  still gone, and `restart` starts nothing. `SessionStopUnconfirmed`: it exited without a clean-stop outcome, so its
  export is unconfirmed. `SessionChanged`: the record changed under the stop; retry. `SessionStillRunning`: it
  outlived SIGKILL.
- Stopping a session inside `efftui --embedded` ends that TUI (exit 130), exports nothing, and returns
  `SessionStopUnconfirmed` (exit 1). `session restart` then starts no replacement. To preserve the embedded TUI's
  telemetry, run `efftui export` before stopping it; `ctrl+x e` does the same. Stopping the session a client-mode
  TUI shows ends the session and leaves the TUI open with its reconnect banner.
- Both are writes (below). Stopping ends the debugger attachment and drops every connected app, which does not
  reconnect. Stop a session you started, or one the owner asks you to.

## Read telemetry

```sh
efftui clients                        # the connected DevTools clients and the active one
efftui spans --limit 20               # newest root spans with per-trace counts
efftui spans --client 2               # roots of one client
efftui spans <spanId> --limit 50      # one span: attributes, errors, children and events
efftui metrics                        # the active client's cached frame (no request to the app)
efftui metrics --history '<key>'      # one series' samples; keys are .frame.views[].key
efftui metrics --refresh              # ask the active client for a snapshot now
efftui metrics --client 2             # ask client 2 for a snapshot without making it active
efftui polling                        # polling status and interval
```

- Lists carry `meta`: `total`, `returned`, `truncated` and `byteBudgetReached`. A truncated list is not the whole
  picture; narrow it or raise `--limit`. Span lists page with `meta.nextCursor` over HTTP (`GET /api/spans?cursor=`).
- Times inside spans are epoch nanoseconds as strings. `metrics` frames promise "observed at `polledAt`"; a refresh
  answers `Stalled` (HTTP 202) when the client has not answered its last request yet.
- `SpanNotRetained`: the span tree caps at 500 roots and evicts the oldest; the span is gone.

## Follow the session

```sh
efftui events                          # GET /api/events, every topic
efftui events --topics metrics,debugger # snapshots and the selected change topics
```

Topics are `clients`, `metrics`, `polling`, `debugger`, `spans` and `ingest`. Invalid or empty comma lists fail with
`InvalidEventTopics`. `--port` and directory discovery work as for other reads. This command needs no debugger lease.

Each connection starts with `session.snapshot` at `seq: 0`. Then it emits `clients.updated`, `metrics.frame`,
`metrics.stalled`, `polling.updated`, `debugger.updated`, `spans.changed` and `ingest.status` for the chosen topics.
`session.snapshot`, `heartbeat` every 10 seconds and `resync.required` always arrive. Each event has `instanceId`
and a sequence number local to that connection. State changes carry a source-owned `revision`, committed with
that projection's value. Clients, ingest, poller and debugger have independent revisions, separate from the shared-write
attribution revision. Snapshots carry their `revisions`. Both `polling.updated` and `metrics.frame` carry the coherent
`polling` and `metrics` state from one poller transition. Writes to those projections answer with the current projection
and `instanceId`. Apply events and responses using one watermark per projection, and reset those watermarks on
instance replacement. `spans.changed` carries tree revision and eviction counts; fetch
spans over their read routes to see the bodies.

On disconnect or 30 seconds without response bytes, the CLI prints a notice on stderr and reconnects after one
second. It resolves the record again and gets a fresh snapshot, so a replacement session has a new `instanceId` and
starts its sequence at zero. `resync.required` says the reader exceeded the bounded queue. It closes the connection
and reconnects immediately. Discard derived state and rebuild it from the fresh snapshot. This feed can drop
telemetry and does not replace an export. `events` starts a session when none is live. If it is gone before the
first event, `events` exits 1 with `NoSession`; after the first event it keeps retrying through session loss and
starts no other.

## Change the session

The owner and you share one session; the last writer wins and each write is attributed to the consumer that made it.

```sh
efftui clients select 2               # make client 2 active; clears metric history for everyone
efftui polling --pause                # or --resume, or --interval 1000
efftui export                         # write spans and metrics to an export file; prints its path
```

Writes are refused from a directory the session was not started in: `SessionNotAdopted`, naming both directories. The
session's `cwd` must be your working directory or contain it. Pass `--adopt`, or `--session <port>`, only when the
owner wants you to change that session. Reads work from anywhere; outside the session's directory they print a
`cwdMatch: false` notice on stderr.

You act as `agent:<name>`. The name is `--agent <name>`, else `EFFTUI_AGENT`, else `cli`. Set `EFFTUI_AGENT` once per
shell so the owner sees who did what, and so your debugger lease stays yours (below).

## Debug a paused program

The program must run with an inspector: `node --inspect app.ts` or `bun --inspect=127.0.0.1:6499/app app.ts`. It
prints a `ws://` URL.

**Agent control is off by default.** Until the owner turns it on in the TUI with `ctrl+x d g`, your `attach` and
lease requests fail with `AgentControlDisabled`. A headless session has it on only when the owner started it with
`efftui serve --agent-control`; one a command started keeps it off. Ask; do not work around it. `efftui debugger`
shows `agentControl`, `agentControlSetBy` once it has changed, and `leaseGeneration`, which numbers each lease taken
within the session's debugger, named by `authorityId`.

**The owner's TUI is `tui:efftui@<pid>`.** Each TUI process names itself with its pid and keeps an event stream open
under that name. A `tui` claim from anything else (turning agent control on or off, taking the lease, attaching) shows
in the owner's TUI, naming who made it, and a claim from a name with no open event stream is a `WARN` line in the
session log. It is not refused, but it is visible: still ask.

```sh
export EFFTUI_AGENT=claude
efftui debugger attach ws://127.0.0.1:6499/app   # attach and keep the lease
efftui debugger pause                            # pause (a debugger statement also pauses it)
efftui debugger                                  # state, generations, controller, agentControl
efftui debugger context                          # the paused fiber's services
efftui debugger span-stack                       # its open spans, innermost first
efftui debugger fibers                           # fibers seen since attach, with spans and locations
efftui debugger reveal                           # where a defect was raised and its values, at a defect pause
efftui debugger object '<objectId>'              # expand a Reference value from the pause
efftui debugger interrupt <fiberId>              # interrupt a fiber at the pause
efftui debugger pause-on-defects on              # or off: pause when a fiber dies with a defect
efftui debugger resume
efftui debugger detach                           # end the attachment and give the lease back
```

- **One controller.** The debugger has one attachment and one controller lease. Reads need no lease. `attach` takes
  the lease when it is free and keeps an immutable 0600 token record at
  `$XDG_STATE_HOME/efftui/leases/<instanceId>/<consumer>/<token-digest>.json`. The consumer directory encodes your
  agent name; later processes use its newest record. Detach or an ended-lease answer retires only the token sent by
  that command. A command from another agent name does not send it.
- **The lease ends** on `detach`, when the debuggee exits, when the owner turns agent control off, when the session
  closes, and when you send nothing that carries the lease for 180 s (`debugger.agentIdleTimeout`). Every command that
  carries it renews it, reads included, so run `efftui debugger` to keep a long investigation alive. An ended lease
  detaches, which disarms pause-on-defects, and a paused program resumes when its inspector disconnects.
- **Lease failures.** `LeaseHeld` names the holder (`tui:efftui@<pid>` is the owner's TUI) and when it was last seen: do not fight
  for control, ask. `LeaseNotHeld` or `NotAttached` with a `lease` field says why your lease ended; the kept token is
  dropped and you can `attach` again.
- **Persistence failure.** `LeasePersistenceFailed` reports the save error and whether the fresh lease was
  `Released`, its previously kept lease was `Retained`, or cleanup `Failed` with a typed failure. Read the debugger
  state before retrying after failed cleanup. Interruption before publishing a fresh token also releases its lease.
- **Generations.** Commands name the attachment and pause they are meant for; by default the current ones. Pass
  `--attachment-generation` / `--pause-generation` from an earlier read to refuse acting on a newer state: a mismatch
  is `StaleState` and nothing runs. A fiber id is only meaningful at the pause you read it from.
- **One command at a time.** A second command while one is in flight is `CommandBusy`. `OutcomeUnknown` means the
  inspector did not answer in time; whether the program acted is unknown, so read `efftui debugger` before retrying.
- Debug values are clipped at 1024 characters, and counted in `meta.clippedValues`.

## Logs

`efftui url | jq -r .log` prints the session's log file: `$XDG_STATE_HOME/efftui/log/serve.log` for a headless
session, `tui.log` in the same directory for one inside the TUI. Lines are logfmt:

```
timestamp=2026-10-08T08:13:27.934Z level=INFO fiber=#1542 message="Shared write" session.write=SetPolling session.consumer=agent:claude session.revision=1 intervalMillis=500 paused=true
timestamp=2026-10-08T08:14:52.484Z level=INFO fiber=#5942 message="Debugger detached because its holder released it" debugger.consumer=agent:claude
```

- `level`: `TRACE`, `DEBUG`, `INFO`, `WARN`, `ERROR` or `FATAL`. Start with `grep -E 'level=(WARN|ERROR|FATAL)'`.
- `session.write`, `session.consumer`, `session.revision`: each shared write, who made it and the revision it made.
- `debugger.consumer`: lease, attach, detach and agent-control changes, with the reason in `message`. A `WARN` line
  `A TUI claim from a consumer with no open event stream: <claim>` names a `tui` consumer that no running TUI streams
  under.
- `port`: DevTools listener changes (`DevTools server listening`, `DevTools server failed`) and session record changes.
- Why a headless session stopped: `Stopping on a signal`, or `Session record missing or replaced; stopping`.

## Without the CLI

The session API is HTTP Basic on loopback, user `efftui`, password from the record. OpenAPI is at `/openapi.json`.

```sh
record=$(efftui url | jq -r .record)
curl -s -u "efftui:$(jq -r .password "$record")" "$(jq -r .apiUrl "$record")/api/metrics"
curl -sN -u "efftui:$(jq -r .password "$record")" "$(jq -r .apiUrl "$record")/api/events?topics=metrics,debugger"
```

`efftui metrics` prints the same body. The lease header is `x-efftui-lease: <token>`, and the consumer header for
writes is `x-efftui-consumer: agent:<name>`.
