# Vendored Repositories

This project vendors external repositories under `repos/`. These are the
authoritative, read-only reference for the libraries they contain:

- `repos/effect` - the Effect TypeScript monorepo (v4).
- `repos/opentui` - OpenTUI, the terminal UI framework.
- `repos/vscode-extension` - the Effect Dev Tools VS Code extension.
- `repos/xstate` - the XState monorepo (v6 beta), including
  `@xstate/effect`.

Each prefix is a squashed snapshot of its pinned upstream commit:

| Prefix                   | Upstream                                            | Pin                                |
| ------------------------ | --------------------------------------------------- | ---------------------------------- |
| `repos/effect`           | `https://github.com/Effect-TS/effect.git`           | `effect@4.2.2` (`41ae3ce`)         |
| `repos/opentui`          | `https://github.com/anomalyco/opentui.git`          | `v0.9.19` (`56d3791`)              |
| `repos/vscode-extension` | `https://github.com/effect-ts/vscode-extension.git` | `effect-vscode@0.10.0` (`64631d4`) |
| `repos/xstate`           | `https://github.com/statelyai/xstate.git`           | `xstate@6.0.0-beta.15` (`a431abd`) |

`repos/vscode-extension` is a plain import. The other prefixes carry `git-subtree`
metadata.

Rules:

- Use vendored repositories as read-only reference material when working with
  the related library.
- Prefer examples and patterns from the vendored source code over generated
  guesses or web search results.
- Read the vendored repository, **not** `node_modules`. Installed packages are
  for the runtime and imports only; they can be stale, partial, or built output.
- Never edit, refresh or regenerate files under `repos/`.
- Do not import from `repos/` - application code imports from the normal package
  dependencies (`effect`, `@opentui/core`, `@opentui/react`, ...).

## Refreshing a Vendored Repository

Refreshing is the owner's call; agents never refresh `repos/`. `git subtree`
needs:

- a full, non-shallow clone, because it looks up the previous squash commit in
  the history of `HEAD`;
- no staged or unstaged change to a tracked file;
- a `git` whose `git subtree -h` works.

First check whether the prefix has subtree metadata:

```sh
git log --oneline --grep="^git-subtree-dir: repos/<name>/*$"
```

If that prints nothing, the prefix is a plain import. Commit its removal, delete
what is left of it, then add it back as a squashed subtree, which records the
metadata. Ignored files survive `git rm`, and `git subtree add` refuses a prefix
that still exists on disk.

```sh
git rm -r -q repos/<name>
git commit -m "chore(repos): remove repos/<name> for git subtree add"
rm -rf repos/<name>
git subtree add --prefix=repos/<name> <url> <ref> --squash
```

If it prints a squash commit, pull:

```sh
git subtree pull --prefix=repos/<name> <url> <ref> --squash
```

Then move the pin in the table. The next pull finds the squash commit through
the history of `HEAD`, so it stays reachable only because pull requests merge
with a merge commit.

## Reference Repositories (opensrc)

`repos/` holds the core vendored libraries we build against. For third-party
projects that demonstrate strong Effect, React, XState, or OpenTUI patterns,
fetch the source with `opensrc` instead of cloning it by hand:

```sh
opensrc fetch <github-repo-url>      # or: opensrc fetch <owner>/<repo>
opensrc fetch <owner>/<repo>@<ref>   # a branch or tag
opensrc path <owner>/<repo>          # prints the cached path, fetching on miss
opensrc list                         # everything already cached
```

`opensrc` accepts a full GitHub URL or an `owner/repo` spec, and caches under
`~/.opensrc/repos/github.com/<owner>/<repo>/<ref>`. Use `opensrc path` to get
the directory to read. Fetched sources follow the same rules as `repos/`:
read-only reference material, never edited, never imported from.

Before building a UI surface, machine, or service, check the relevant reference
for a proven solution and follow it. This list is a starting point, not a fixed
set - add repos as we find good patterns:

| Reference | Fetch                                     | What to copy from it                                                                         |
| --------- | ----------------------------------------- | -------------------------------------------------------------------------------------------- |
| t3code    | `opensrc fetch pingdotgg/t3code`          | React 19 + Effect Atom app, contracts, event-sourced decider/projector, multi-surface layout |
| executor  | `opensrc fetch UsefulSoftwareCo/executor` | React + Effect Atom, package layering, plugin boundaries                                     |
| rat-stack | `opensrc fetch joelhooks/rat-stack`       | XState 6 + `@xstate/effect` machines, `createEffectActor`, capability/projection design      |
| opencode  | `opensrc fetch anomalyco/opencode`        | OpenTUI app shell, `@opentui/keymap`, leader/which-key sub-menus, dialogs, keybind table     |
| hunk      | `opensrc fetch modem-dev/hunk`            | OpenTUI React app, panes/sidebar/status-line, themes, keyboard modes, PTY tests              |
| ghui      | `opensrc fetch kitlangton/ghui`           | OpenTUI React keybind contexts, modal frames, view/workspace structure                       |

Use these heavily and copy what works; do not freestyle UI, key handling, or
machine structure when a reference already solves it.

## Product and Architecture

We are building a terminal UI for Effect Dev Tools. The TUI mirrors the VS Code
extension in `repos/vscode-extension` - Clients, Tracer, Metrics, Effect
Context, Span Stack, Fibers, Breakpoints, and the Extended Tracer webview - and
adapts those surfaces to a TUI. When the extension already defines a surface,
match its behavior and information architecture instead of inventing a new one.

The stack is fixed:

- Effect v4 for services, schemas, streams, and concurrency.
- XState 6 (`xstate`) with `@xstate/effect` for UI and lifecycle state.
- React 19 rendered by `@opentui/react`.
- OpenTUI for the UI: `@opentui/core`, `@opentui/react`, `@opentui/keymap`.

Rules:

- From the first release, session HTTP and SSE contracts change only additively
  so sessions started by older released efftui versions stay usable. A
  breaking change needs an owner decision.
- **Keep state out of React.** Components are presentational: they read atoms
  and dispatch events. No `useState` / `useReducer` / `useEffect` for
  application state, and no ad-hoc stores or context holding domain state.
- **One machine per UI chunk.** Each screen, pane, or flow is a `setupEffect`
  machine whose declared `createEffectLogic` actors own side effects. Expose it to
  React with `createActorAtoms` (`@xstate/effect/atom`) and `@effect/atom-react`
  (`useAtomValue` / `useAtomSuspense` / `useAtomSet`), sharing one
  `Atom.runtime` and `RegistryProvider`. `useSelector` from `@xstate/react` on
  an existing `EffectActor` is the alternative. See
  `repos/xstate/packages/xstate-effect/docs/atoms-and-react.md`.
- Start Effect-backed machines with `createEffectActor`, never `createActor`.
  Register side effects as declared `createEffectLogic` actors; do not inline them.
- **Build in vertical chunks.** Ship each surface as a working, testable chunk
  before starting the next. Do not scaffold several unfinished surfaces at once.
- Use `@opentui/keymap` for all key handling, modeled on opencode: a declarative
  keybind table, a leader key, layered focus/mode scopes, and dialogs or
  which-key panels for sub-menus. Reference
  `packages/tui/src/keymap.tsx` and `packages/tui/src/config/keybind.ts` in the
  fetched opencode source. See `repos/opentui/packages/keymap` for the API.
- Keybindings follow lazygit/lazydocker conventions: single-key actions for the
  focused pane, `tab` / `shift+tab` to move between panes, `?` for help, `esc`
  to cancel, and discoverable sub-menus for everything else.

### Moving to Effect UI

The UI has moved from React and XState to Effect UI (`effect/ui`, `@effect/ui-opentui`): no React component and no machine
is left outside tests, and the React and XState rules above apply to no new code. Read `repos/effect/packages/effect/src/ui` and
`repos/effect/packages/ui/opentui` before writing a component.

- Write a new view as an `OpenTui.component` in `<section>/views/<view>/<Name>.ts`, with its pure state changes in
  `state.ts` beside it. `src/clients/views/list/` is the example. Do not add a React view or a machine.
- When the views of a section share facts, such as a selection, the section has a component of its own in
  `<section>/wiring.ts`. It subscribes to the services, gives the facts to its views as props and handles what they emit.
  `src/metrics/wiring.ts` is the example.
- A component's Model holds UI state only. Facts stay in Effect services and reach it through subscriptions. A side
  effect is a `Command` or a `Mount`.
- Shared parts: `src/ui/text.ts` (the only file that may use `h.text`, `h.span` and the other text elements),
  `src/ui/overlay.ts`, `src/ui/measured.ts`, `src/ui/split-pane.ts`, `src/ui/shared.ts` and
  `src/keymap/KeyCommands.ts`. Add to one of them only what the view you are writing needs.
- `src/app/Shell.ts` is the root component: it draws the whole screen, and its Model says where the user is (`at`, with
  its pure steps in `src/app/state.ts`). A fact that a pane and the header or the status line both show goes up from the
  pane as an event and back down as a prop, so every frame shows one value. `src/app/agreement.test.tsx` checks this
  while the session changes.
- `src/app/mount.ts` puts the shell and the keymap on a renderer. The keymap hands each command to `KeyCommands` inside
  the key press, and `SwitchKeyLayers` turns its layers on and off inside the shell's update, so every key of one
  terminal read finds the state the key before it left. The keys that quit do not go through the shell, so they work
  after it crashed. `src/keymap/key-order.test.tsx` and `src/app/crashed-pane.test.tsx` check this.
- Slice 9 removes the React and XState packages, their lint rules and the rules above that name them.
- Test a component with `src/testing/component.ts`: mount it with `TestHost.mount`, send keys with `press`, wait with
  `reach`.

## Project Conventions

- Application code lives in `src/`. `bun run lint`, `bun run fmt` and
  `bun run typecheck` cover the whole repository except `repos/`, the tooling
  directories below, `licenses/` and the other paths their configs ignore. The
  project's own lint entries in `oxlint.config.ts` are scoped to `src/`.
- Git tracks `.agents/traits/`, `.grok/config.toml` and `.pi/mcp.json`. Everything
  else under `.agents/skills/`, `.claude/`, `.grok/` and `.pi/` is ignored and local
  to each machine.
- Tooling directories (`.agents/`, `.claude/`, `.grok/`, `.pi/`, `.vscode/`) and
  the vendored repos under `repos/` are never linted or formatted. `/repos/` is
  in `.prettierignore` too, because oxfmt would otherwise follow the
  `.oxfmtrc.json` files vendored under it.
- The package published from this repository is `@markvella/efftui`.
- Private workspace packages and path aliases use the `@efftui/` prefix (for
  example `@efftui/ui`, `@efftui/testing`) and are never published.
- Never climb with `../`; lint rejects it. Reach a directory outside your own
  subtree with `@efftui/...` (for example `@efftui/testing/effect-test.ts`) and
  use `./` for the same directory or below.
- Tests sit beside the code they cover. Helpers that tests of several directories share live under `src/testing/`, and
  the release ones under `src/release/testing/`.
- Programs node runs directly (`src/debugger/fixtures/*-program.ts`,
  `src/demo/debuggee.ts`, `src/testing/run-fixture.ts`) keep relative imports
  and import nothing local except `run-fixture.ts`, because node ignores
  tsconfig `paths`. Add a new node-run program to the node override in
  `oxlint.config.ts`, which rejects `@efftui/` there.
- A section (`clients`, `tracer`, `metrics`, `debug`) owns its domain facts at
  `src/<section>/`, lists its surfaces' views in `<section>/routes.ts`, and
  keeps each view at `<section>/views/<view>/` with that view's own
  state.
  Only `<section>/wiring.ts` and `src/app` import a view. A view never imports
  another view or its section's `wiring.ts`; it reads a cross-view fact through
  a section channel (`<section>/atoms.ts`, forwarded in `wiring.ts`). The lint
  rule `efftui/view-boundaries` enforces this.
- Keep code clean: separate logical groups of statements with a blank line,
  keep related variables together, write few comments, and test behaviour, not
  implementation.
- When a review finding comes up more than once, add a lint rule for it (the
  project's plugin lives under `tools/lint/efftui/`) instead of fixing it by hand
  again. Add a fixture for it under `tools/fence/`; the fence fails without one.
- `oxlint.config.ts` adds the `efftui` rules and this project's entries to the
  reference config under `tools/oxlint/` (see [Tooling rules](#tooling-rules)).
  A reference rule stays on unless it cannot apply to a terminal UI, contradicts
  this file or a trait, or reports a false positive; turn it off beside a
  one-line reason, scoped to the files that need it. An `oxlint-disable` comment
  is refused, so a single false report gets an entry for that one file.

## Dependency Management

Every dependency in this repository MUST be installed through a Bun catalog
reference. This applies to the entire repo architecture, including the root
package and any future workspace packages.

- Declare dependency versions only in `package.json` under `catalogs`.
- In `package.json`, always reference a catalog (`"catalog:runtime"` or
  `"catalog:development"`), never a semver range, tag, URL, or tarball.
- Put runtime dependencies in the `runtime` catalog and build/dev-only
  dependencies in the `development` catalog. Add new catalogs only when a new
  category of dependency is needed.
- Add dependencies with `bun add --catalog` (or `bun add --catalog=<name>`) so
  the resolved version lands in the catalog; the catalog is the single source of
  truth for versions.

Bun is the runtime and package manager for this repository, and the toolchain is
TypeScript 7, run as `tsrs` with the Effect diagnostics patched in by
`effect-tsgo` at install. Node runs the gate scripts; `package.json#engines`
names its version. Run the app with `bun run start`, the quick checks with
`bun run check` (typecheck, lint and formatting) and everything with
`bun run gate`.

## Learning Effect, XState, React, and OpenTUI

This repository uses Effect v4. Read the vendored sources, never `node_modules`.
Their pins are in the table at the top of this file:

- Before writing any Effect code, read `repos/effect/LLMS.md` **completely** and
  follow the links in the file when required.
- For deeper material and runnable examples, read `repos/effect/ai-docs/src`.
- For API details the guide does not cover, read the source in
  `repos/effect/packages/effect/src`.
- For XState v6 and `@xstate/effect`, read
  `repos/xstate/packages/xstate-effect/README.md` and its `docs/` (especially
  `atoms-and-react.md`, `effect-logic.md`, and `matching-states.md`). v6 beta
  syntax differs from v5 - verify machine configs against the source, not memory.
- For React/Effect UI wiring, consult the `t3code` and `executor` references
  above; do not hand-roll state that an atom or machine already owns.
- For OpenTUI work, read `repos/opentui` (`AGENTS.md`, package docs, and source).
- For the Dev Tools protocol and extension behavior, read
  `repos/vscode-extension`.

## Effect Coding Conventions

Use Effect's own APIs instead of JavaScript built-ins. This is our house style.

- **Do not read `_tag` directly and do not `switch` on tags.** Pattern match with
  `Match`, so TypeScript enforces exhaustiveness:

  ```ts
  Match.value(value).pipe(Match.tag("A", onA), Match.tag("B", onB), Match.exhaustive)
  ```

  For handler-map style use `Match.tagsExhaustive`,
  `Schema.TaggedUnion(...).match`, or `Data.taggedEnum(...).$match`; for tagged
  errors use `Effect.catchTag` / `Effect.catchTags`.

- **Prefer Effect-native modules where an equivalent exists**: `Array` / `Chunk`
  / `Iterable` for collections, `Record` / `Struct` for objects, `Number` /
  `BigInt` for arithmetic, `DateTime` / `Duration` for time (not `Date` or
  `Date.now`), `Option` / `Result` for absence and success/failure (v4 uses
  `Result`, not `Either`), `Equal` / `Hash` / `Order` / `Equivalence` for
  comparison, and `Predicate` for runtime guards (never hand-roll `isString` /
  `isRecord`).
- **Keep async and concurrency inside Effect**: use `Effect.promise` /
  `Effect.tryPromise` / `Effect.callback` instead of raw Promises, and
  `Effect.all` / `Effect.forEach` (with `concurrency`), `Fiber`, `Semaphore`,
  `Ref`, `SynchronizedRef`, `Queue`, `PubSub`, and `Deferred` instead of ad-hoc
  mutable state and manual parallelism.
- **Define a service operation that takes arguments with
  `Effect.fn("<Service>.<operation>")`.** Define a zero-argument operation as
  a value, `Effect.gen(...)` piped to `Effect.withSpan("<Service>.<operation>")`
  (the type checker's `lazyEffect` rejects zero-argument functions and
  `effectFnIife` rejects `Effect.fn(...)(...)()`). Pipe a single
  effect to `Effect.withSpan` without a generator. Use generator bodies and
  set span attributes with `Effect.annotateCurrentSpan`. A private step that
  does its own I/O, such as one HTTP request, gets a span the same way; thin
  wrappers and pure helpers stay untraced.

The linter and the type checker backstop some of this. Write it correctly the first time instead of
generating code that has to be refactored later.

## Skills

The external skills below are not committed. `skills-lock.json` records their
sources; restore them with `npx skills experimental_install`, which writes them
to the ignored `.agents/skills/`. Each agent tooling directory (`.claude/`,
`.grok/`, `.pi/`) links to them from its `skills/`; the links are local-only and
gitignored, so recreate them on each machine. Load the relevant skill before
starting the matching task:

- `effect-service-design` (Dillon Mulroy) - designing Effect services, Layers,
  and composition.
- `effect-client-wrapper` (Rhys Sullivan) - wrapping third-party SDK clients
  (Stripe, Resend, AWS, ...) with Effect.
- `effect-ts` (official Effect skill) - the general reference for writing Effect
  code.
- `effect-v3-to-v4` (official Effect skill) - migrating across the v3/v4
  boundary.
- `opentui` - building terminal UIs with OpenTUI (Core, React, components,
  testing).
- `herdr` - controlling the Herdr terminal multiplexer.
- `traits` - capturing Mark's coding preferences and checking work against them
  (see [Traits](#traits)). Its source is the installed `traits` package, so run
  `bun install` before `npx skills experimental_install`.

`skills/efftui/SKILL.md` is different: it is committed product source, shipped
in the npm package to teach a coding agent the efftui session commands. Change
it together with the commands it describes.

## Traits

Mark's coding preferences live in `.agents/traits/*.md`, one trait per file,
managed by [Traits](https://traits.sh). `traits.ts` configures it: the decision
and language models run on OpenRouter, and `excludes` keeps vendored code out of
a check. `.agents/traits/traits.sqlite` is a local index and is gitignored.

Use the `traits` skill with the `traits` MCP server's tools:

- `check_traits` on the files you changed, after edits and before a commit.
- `derive_trait` when Mark corrects you or states a lasting preference. Saving a
  trait needs his approval; permission to edit code is not that approval.

The server is the installed `traits` package, started with `bun x traits` from
the checkout root. Each agent reads its own committed config:

| Agent       | Config                                                |
| ----------- | ----------------------------------------------------- |
| Claude Code | `.mcp.json`; approve the server once in `claude`      |
| Grok        | `.grok/config.toml`                                   |
| OpenCode    | `opencode.jsonc`                                      |
| Pi          | `.pi/mcp.json`; pi reads it only in a trusted project |
| Antigravity | user-level only: `~/.gemini/config/mcp_config.json`   |

Antigravity has no project-level MCP config, so add the server once per machine:

```sh
npx add-mcp "sh -c" --args "exec ./node_modules/.bin/traits" --name traits -g -a antigravity -y
```

Change a server entry with [`add-mcp`](https://github.com/neon-solutions/add-mcp)
(`npx add-mcp "bun x traits" --name traits -a pi -a opencode -a claude-code -a grok-build -y`),
not by hand, so every agent's file stays in step.

The models need `OPENROUTER_API_KEY` in the server's environment. Where a session
does not already export it, `.env.tpl` names its 1Password reference: start the
agent with `2password env run .env.tpl -- <agent>`. Never write the key to a
tracked file.

## Testing the TUI

We build a terminal UI with OpenTUI. Do not assume a component renders correctly
from the code alone - run it and inspect the real output. Use the `herdr` skill
to start the app in a pane and read back the rendered terminal output
(`HERDR_ENV=1` is required). Use OpenTUI's `TestRenderer` for automated checks
where possible.

- Use herdr for every terminal pane, never tmux. Size a pane with
  `herdr pane split --ratio` or `herdr pane resize`, and close the panes and tabs
  you open.
- Run the app with `HOME`, `XDG_CONFIG_HOME` and `XDG_STATE_HOME` all pointed at
  a throwaway directory. The owner's shell exports both XDG variables, so
  overriding only one of them, or only `HOME`, still writes logs and session
  exports into the real state directory. The test preload
  (`src/testing/session-cleanup.ts`) already does this for `bun test`.

### Testing Effects

Write Effect tests with `it.effect`, `it.live` or `testEffect(layer)` from `src/testing/effect-test.ts`, modeled on
opencode v2's helper with a runner-owned timeout added. The runner scopes each test, interrupts it at its timeout and
prints its Cause. The lint rule `efftui/no-manual-effect-run-in-tests` rejects `Effect.run*` in a test file.

- `it.effect` runs on TestClock. Advance time with `TestClock.adjust`. Use `it.live` only for real time, ports,
  files or subprocesses.
- A test fails at 5 s unless you pass its budget as the third argument. `setDefaultTimeout` does not reach it.
- Declare `const it = testEffect(layer)` once near the top of a file, so the services a test gets are visible there.
  Never build a `ManagedRuntime` in a test. Loop over case tables with `for ... of`.
- Run the real implementation. Avoid mocks where a real layer works, and do not recompute the expected value in the
  test.
- Assert inside `Effect.gen`. Check typed failures with `Effect.flip` or `Effect.exit`.
- Stub part of a service with `Layer.mock`. A call to a method you did not stub dies, which is the signal you want.
- Give a test `ConfigProvider` with `Layer.provideMerge`, never `Layer.provide`. With `Layer.provide`, config read later
  at runtime falls back to the real environment.
- Both runners send `Console` output to `TestConsole`. To check what a test printed, read `TestConsole.logLines` and
  `TestConsole.errorLines`; a spy on `console` sees nothing and passes.
- Wait on a readiness signal (`waitFor(actor, ...)`, a `Deferred`, a `Latch`), never a fixed sleep. A sleep is fine
  only when the delay is the behaviour under test.
- Render tests stay on `bun:test` and reach Effects through a `src/testing` helper, such as `startSession` in
  `app-session.ts`, `onDisk` and `temporaryDirectory` in `disk.ts`, or `pickFreePort` in `free-port.ts`.
- `bun test` runs on Linux and macOS. The process probes in `src/testing/serve-process.ts` read `ss` and `/proc` on
  Linux and `lsof` on macOS. The `ensureSession` check of a spawned serve's environment reads `/proc/<pid>/environ`,
  so it runs on Linux only and shows as skipped elsewhere. CI runs tests only on Linux, in the
  gate job, the perf job and the release workflow's `check` job, so no CI job exercises the macOS probes.

### Performance gate

`.github/workflows/perf.yml` runs `bun run perf:gate` (`src/remote/responsiveness.test.ts`) on every pull request, in
one `ubuntu-24.04` job; `bun test` runs it too. It puts a real session and the remote layer in one process, both on
`TestClock`, and fails when:

- a span takes more than 50 virtual ms from the session to the remote store, with the session empty or holding a
  1,011-span trace: a scheduled delay on the update path.
- under a span every 50 virtual ms, a span takes more than 200 virtual ms to reach the tree the Tracer views read: more
  than one pass through each 100 ms throttle.
- under that stream, the session sends more than one `spans.changed` per 100 virtual ms.
- the remote client sends any request over 30 idle virtual seconds, or over the 3 real seconds after them: polling.
- while a span-tree fetch is held, 5 `spans.changed` cost more than 2 fetches, or 20 do not cost exactly what 5 do:
  coalescing.
- one invalidation with the trace held costs more than 1.25x its clean body, or 128 B more than with 900 fewer spans
  held: deltas.
- the full span tree for the trace costs more than 1.25x its clean body: the span encoding.

Run it locally with `HOME`, `XDG_CONFIG_HOME` and `XDG_STATE_HOME` pointed at a throwaway directory. Its thresholds
come from calibration on the GitHub runner, where every signal is exact on a clean head and each check fails under a
seeded regression. Never loosen one to make a run pass. A change meant to grow the encoding sets
`invalidationCleanBytes` or `fullTreeCleanBytes` to the value the failure prints, in the same pull request, and says
why.

A raw timer escapes `TestClock`, so the virtual checks cannot see its delay or poll. `efftui/no-raw-timers` rejects one
in `src/` outside tests and `src/testing`: `setTimeout` or `setInterval` bare or through `globalThis` or `global`, any
value import of `timers`, `node:timers` or their `/promises` modules, and `Bun.sleep` or `sleep` imported from `bun`.
`oxlint.config.ts` enables the rule with the rest, and the perf job runs it alone from `tools/lint/raw-timers.json`
with `bun run lint:timers`, so unrelated lint findings never fail that job. The rule rejects the forms a contributor
would plausibly write and never rejects erased TypeScript (types, type-only imports and exports, `declare` and
declaration files), though a `declare` never hides a runtime call. Aliases such as `const g = globalThis`, computed
access with a non-literal key, `require`, dependencies and deliberately evasive syntax pass it; the 3 real idle seconds
are the backstop and catch such a poll only when it fires within them.

Wall-clock budgets (B1-B5 and the 250 ms steady state) are laptop measurements with
`src/testing/remote-budget.measure.ts`, not CI checks. It reads `/proc`, so it runs on Linux only.

The same job then runs `bun run perf:cpu` (`src/testing/cpu-guard.measure.ts`), which `bun test` skips. It measures
the thread CPU the session spends ingesting the 10,011-span large trace and the client spends decoding its span tree,
each divided by a calibration workload in the same process, so the ratio holds across runner CPUs. It fails when the
ingest ratio is over 3.56 or the decode ratio is over 2.30, printing both with their per-round values. It catches about
+30% CPU on ingest or +40% on decode, not less. The ceilings come from 20 clean jobs on the GitHub runner with this
exact workload, warm-up rounds and measured rounds; a change to any of them needs 20 new clean jobs, and a failing run
is never fixed by raising a ceiling. The calibration workload lives in `src/testing/cpu-calibration.ts`, which lint
holds to `effect` imports only, so an app slowdown cannot slow the baseline with it. Run it locally with the same
throwaway `HOME` and XDG directories; a ratio on a loaded laptop is not calibrated.

## Working in This Repository

- Record guidance every agent needs in this file. Several agents work here, so
  notes kept in one agent's private memory are invisible to the rest.
- GitHub writes stay inside `mark-vella/efftui`. Do not open issues,
  comments or pull requests on dependencies.
- Evidence for a pull request goes in that pull request: its description or
  comments carry the tables, numbers, command output, captured frames and run
  links. Never upload evidence to a side branch.
- Merging a pull request needs the owner's explicit approval. Merge with a merge
  commit; never squash or rebase.
- After a merge, prune everything merged: the local and remote branches, and
  their worktrees once `git status` shows them clean. A branch counts as merged
  when its work is on `main`, even if its commits were rewritten on the way.
  Keep a branch whose worktree another agent thread is still using.

## Releasing

`efftui` ships as `@markvella/efftui` on npm (a Node launcher) plus one `@markvella/efftui-<target>` package per
target (`linux-x64`, `linux-arm64`, `darwin-arm64`), and as archives on a GitHub release. The release CLI owns every
step (`bun run release <command> --help`); `.github/workflows/release.yml` only sets up runners and calls it.

`release build` fails until `src/release/notices/inventory.ts` explains every third-party package, asset and inlined
library the binary embeds; [docs/third-party-notices.md](docs/third-party-notices.md) says how to update it.

A Bun bump (`packageManager`) regenerates `licenses/bun/` in the same pull request: `docs/bun-runtime-licensing.md`.

### Cutting a release

Run on a clean `main`:

```sh
bun run release version 0.1.0                        # set package.json, commit, tag v0.1.0; prints the push command
bun run release check                                # optional: the checks the tag run gates on (about 7 minutes)
bun run release build && bun run release smoke       # optional: build and smoke this machine's target
bun run release version 0.1.0 --push                 # atomic push of main and v0.1.0, which starts the workflow
```

- A version with a prerelease part (`0.1.0-rc.1`) publishes under the npm dist-tag `next` and marks the GitHub release
  as a prerelease. Any other version publishes under `latest`.
- `version` converges: after a failed push, rerun `release version <x.y.z> --push` and it pushes the commit and tag
  it already made.
- Push one tag at a time. Wait for a release run to finish before pushing the next tag, because two runs in flight
  race the `latest` dist-tag and GitHub's latest release.

The tag push runs `release.yml`:

1. `check`, on `ubuntu-24.04`: `release check --tag` runs `gate` (typecheck, lint, the format check, the full test
   suite, models and the fence) and `perf:cpu` on the tagged commit.
2. `build`, on native `ubuntu-24.04`, `ubuntu-24.04-arm` and `macos-15` runners: `release build --tag`, then upload
   the staged tarballs and archives.
3. `smoke`, on the same three runners after every `build`: download all staged tarballs and run `release smoke --tag`.
4. `verify-publish`, after `check` and `smoke`: `release publish --dry-run --tag` over all staged tarballs, with no
   credentials.
5. `publish-npm` (environment `release`, npm trusted publishing through OIDC), after `check`, `smoke` and
   `verify-publish`: `release publish --tag`, platform packages first and the launcher last.
6. `github-release` (environment `release`, secret `EFFTUI_GITHUB_TOKEN`): `release github --tag` creates the release
   with generated notes and uploads the archives and `SHA256SUMS`.

Nothing publishes unless `check`, every `smoke` and `verify-publish` pass. `src/release/workflow.test.ts` pins the
parts of `release.yml` that gate publishing, so any change to them fails the test until someone edits it on purpose:

- The jobs are exactly `check`, `build`, `smoke`, `verify-publish`, `publish-npm` and `github-release`. The workflow
  has `permissions: {}` and no `defaults`.
- Each job's `needs`, `if`, `environment`, `permissions`, `runs-on`, `strategy`, `continue-on-error` and `defaults`
  deep-equal a literal table in the test, read from the parsed YAML without dropping keys. A field the table leaves
  absent must be absent. So only `publish-npm` and `github-release` have an environment, exactly `release`, and only
  `publish-npm` has `id-token: write`. Their `if` is exactly `github.event_name == 'push'`, and no other job has one.
  No job sets `continue-on-error` or `defaults`.
- `build` and `smoke` run on `${{ matrix.runner }}` with `fail-fast: false` and a matrix of exactly one key,
  `include`: `linux-x64` on `ubuntu-24.04`, `linux-arm64` on `ubuntu-24.04-arm` and `darwin-arm64` on `macos-15`.
  Those are the targets in `src/release/targets.ts`.
- In the table, every job outside `check`, `build`, `smoke` and `verify-publish` has `check`, `smoke` and
  `verify-publish` upstream.
- `check`, `smoke` and `verify-publish` each have exactly one step whose `run` mentions `release check`,
  `release smoke` or `release publish`. That step is exactly `run: <the command in release.yml>`, with no other key.
- No step of any job sets `continue-on-error`, to any value.

The test reads only those fields. A deliberately evasive edit elsewhere passes it, such as a setup step that rewrites
the `package.json` scripts a gate runs, a job or workflow `env` that changes what a gate command does, a different
`actions/checkout` ref, or an `on:` trigger that adds a branch push, where the `release` environment's `v*` tag rule
is the backstop.

The full suite gates on Linux only; the macOS and Linux arm64 runners build and smoke their targets but do not run
it. `release check`'s `perf:cpu` ceilings are calibrated on the GitHub `ubuntu-24.04` runner only, so a local run can
fail it on a loaded or different machine.

`release smoke` installs efftui the way users do. It serves this machine's platform package, the launcher and every
other staged platform package from a local registry, then installs only `@markvella/efftui@<dist-tag>` globally with
npm and then Bun, so a prerelease installs `@next`. It fails unless each install picked only this machine's platform
package. With only Node on PATH, it runs the installed `efftui --version` and `efftui doctor`, starts the TUI in a
pseudo-terminal until it shows `Server listening on port <port>`, quits it with `q`, and stops the session the TUI
left collecting with `efftui session stop`.

Every command given `--tag` checks that it equals `v` plus the package.json version.

To prove the workflow without publishing, run it on a branch: `gh workflow run release.yml --ref main`. That runs
`release check`, builds and smokes every target and runs `npm publish --dry-run` on every staged tarball, including a
version npm already has, which it reports instead of skipping. The two publishing jobs run only on a tag push.

### When a release run fails

Use **Re-run failed jobs**, never **Re-run all jobs**.
A tag run keeps its build artifacts for 7 days, and a `workflow_dispatch` proof run keeps them for 1 day, so rerun
within that window. Artifacts count against the account's Actions storage quota.

- A rerun of `publish-npm` skips every package the registry already holds, so it publishes only what is left, launcher
  last.
- A rerun of `github-release` reuses the existing release and skips every asset whose digest matches.
- Re-run all jobs rebuilds the binaries, and the new archives differ from the uploaded ones. `github-release` then
  stops with `GitHub.AssetConflict`, naming both digests. Nothing is overwritten; a human decides which bytes are right.

### Commands and settings

| Command                                        | Does                                                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `release version <x.y.z> [--push]`             | Bump package.json on clean `main`, commit, annotated tag; `--push` pushes both                        |
| `release check [--tag v<x.y.z>]`               | Run gate and perf:cpu in a temporary HOME; stop at the first failure                                  |
| `release build [--tag v<x.y.z>]`               | Compile for this machine, stage its npm tarball, the launcher tarball and archive                     |
| `release smoke [--tag v<x.y.z>]`               | Install the launcher globally with npm and Bun from a local registry; run `--version`, `doctor`, TUI  |
| `release publish [--tag v<x.y.z>] [--dry-run]` | Publish all staged tarballs to npm, platforms first; skips published versions; `--dry-run` checks all |
| `release github --tag v<x.y.z>`                | Create the GitHub release and upload the archives and `SHA256SUMS`                                    |

Staged files live under `dist/release/` (ignored). Environment variables:

- `EFFTUI_NPM_REGISTRY`: the registry `publish` uses. Default `https://registry.npmjs.org/`.
- `EFFTUI_NPM_PROVENANCE`: pass `--provenance` to `npm publish`. Default `true`; only tests set it to `false`.
- `EFFTUI_GITHUB_TOKEN`: the token `release github` uses. `GITHUB_REPOSITORY` (`owner/repo`) and `GITHUB_API_URL`
  (default `https://api.github.com`) come from Actions.

### One-time setup (owner)

Do this once, before the first real tag:

1. Make `mark-vella/efftui` public. npm provenance and environment secrets need it, and
   `repository.url` in package.json must name the final repository.
2. Confirm the npm account `markvella` owns the `@markvella` scope, and turn on 2FA.
3. `npm trust` needs a package that exists. For `@markvella/efftui` and each
   `@markvella/efftui-{darwin-arm64,linux-arm64,linux-x64}`, publish a placeholder `0.0.0` from a directory holding only
   a `package.json` (name, version, license, repository, description "placeholder") and a `README.md`:
   `npm publish --access public`. Optionally `npm deprecate <pkg>@0.0.0 "placeholder"`.
4. For each of the four packages:
   `npm trust github <pkg> --file release.yml --repo mark-vella/efftui --env release --allow-publish`.
   Check with `npm trust list <pkg>`.
5. Create the GitHub environment `release`, with a deployment rule that allows tags matching `v*` only. A required
   reviewer is optional and gives a manual gate before publishing.
6. Create a fine-grained PAT: resource owner `mark-vella`, repository `efftui` only, `Contents: Read and
   write`, expiry at most one year (set a rotation reminder). Store it as the `release` environment secret
   `EFFTUI_GITHUB_TOKEN`.
7. Leave "immutable releases" off: `github-release` uploads assets after the release exists. The workflow's own
   `GITHUB_TOKEN` stays read-only; the PAT does the writing.

# Tooling rules

Run `bun run gate` before you finish a change. It runs typecheck, lint, the format check, tests, models and any `gate:*` script, then the fence, which plants bad code and fails if a tool accepts it. `bun run check` is the quick part without tests. Use only Bun, the manager that `package.json#packageManager` names. The gate scripts run on Node, so a bare `node` must be the version in `package.json#engines`.

This section and the ones below it come from the reference setup. Where one of them contradicts a rule above, the rule above wins.

When a check fails, fix the code. Do not weaken a compiler flag, a rule or a severity, and do not add an `oxlint-disable` comment or run `oxlint --suppress-all`.

The root config files, `tools/oxlint/`, `tools/gate/` and the bundled files in `.agents/` came from a reference setup. `oxlint.config.ts` holds only this project's entries. In the other root files, add local entries after the reference entries. Do not change a reference entry. Reason: an update applies the reference diff file by file, and an edited line turns that into a hand merge.

## Read before you start

| When you are about to…                                                            | Read                               |
| --------------------------------------------------------------------------------- | ---------------------------------- |
| write the first service, port or adapter, or handle an error from another package | `.agents/guides/settle-errors.md`  |
| build something with phases, or code that reads state, waits, then writes         | `.agents/guides/state-machines.md` |
| add a package or an app, or import one package from another                       | `.agents/guides/packages.md`       |
| test a rule that says always or never, write a fake with state, or fix a bug      | `.agents/guides/tests.md`          |
| write or change a `*.tla.ts` model                                                | `.agents/guides/tla.md`            |
| need a real-world Effect v4 reference codebase when in doubt                      | `.agents/effect-references.md`     |
| touch `infra/` or run an `infra:*` script                                         | `infra/github/README.md`           |

## Running tests

`bun test <path>` while you edit, `bun test` for the whole suite. Tests run on `bun:test`, not Vitest, and follow [Testing Effects](#testing-effects): `testEffect(layer)` provides the services. Where a guide in `.agents/guides/` shows `@effect/vitest`, use that helper instead.

## Effect gates

Read Effect from `repos/effect/`, as [Learning Effect](#learning-effect-xstate-react-and-opentui) says: `LLMS.md`, `ai-docs/src` and `packages/effect/src`. Prefer a pattern from there over memory: Effect 4 differs from what you know. Its tests show real use, and its v3 migration notes help with old code. Search tools skip `repos/`, so name the path: `rg <term> repos/effect/packages`. When still in doubt about real-world Effect v4 architecture or patterns, check the curated repositories in `.agents/effect-references.md`.

Our gates are stricter than those examples. Write these forms:

- `import * as Effect from "effect/Effect"`, not `import { Effect } from "effect"`.
- `Schema.TaggedError<NotFound, { readonly brand: unique symbol }>()(...)`. `Schema.Class` takes the same brand.
- `NotFound.make({ ... })`, not `new NotFound({ ... })`.
- `Effect.logError("failed", cause)` or `Effect.annotateLogs({ ... })`, with no values inside the message.

## Exceptions

An exception is a new entry in `overrides`, scoped to the files that need it: in `oxlint.config.ts` with a one-line reason and a fixture in `tools/fence/`, or at the end of the Effect plugin block in `tsconfig.json`. The fence fails when a lint entry has no fixture. `tsconfig.json` has to stay plain JSON, so put the reason for an entry there in a comment beside the code it covers. Know these traps:

- In `tsconfig.json` a glob needs a file part. `**/test/**` matches nothing and gives no warning. Write `**/test/**/*.ts`, then plant an error to see it work.
- A later entry replaces an earlier entry's options for the same rule. It does not merge them. Repeat what you still need.
- A type assertion is refused everywhere in `src/`. Outside it, one needs a `// SAFETY:` comment on the line above, and `as unknown as T` is refused even with one.
- `effectrc/no-manual-tagged-type` also hits wire types you do not own and generic `_tag` constraints. Those files get an override.
- Some messages point to the wrong fix. With `effect/Array` in scope, write `Array.sort(items, order)`, because the curried form trips `unicorn/no-array-sort`. With `effect/String` in scope, write `globalThis.String.raw`.

Order for a clean run: `bun run lint --fix`, `bun run fmt`, `bun run lint`.

## Adding a dependency

Versions are exact and live in a named catalog: `runtime` for what the shipped program imports, `development` for the rest. Always name the catalog:

```sh
bun add <name> --catalog=runtime
bun add -d <name> --catalog=development
```

## Checking traits

Call `check_traits` with the changed paths before you finish, when the traits MCP server is connected. Omit `traitNames`. A project trait is another file in `.agents/traits/`.
