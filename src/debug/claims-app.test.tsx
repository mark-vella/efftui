import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as PubSub from "effect/PubSub"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import { act } from "react"

import { BunCrypto } from "@effect/platform-bun"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import {
  AttachmentGeneration,
  AuthorityId,
  DebugAuthority,
  DebuggerChange,
  DebuggerState,
  DetachReason,
  LeaseGeneration,
  LeaseToken,
  PauseGeneration,
  debugAuthorityWithoutDependenciesLayer,
} from "@efftui/debugger/DebugAuthority.ts"
import type { Consumer, DebuggerUpdate } from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState } from "@efftui/debugger/EffectDebugger.ts"
import { RemoteConnection, RemoteSession } from "@efftui/remote/RemoteSession.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { SessionNotAdopted } from "@efftui/session/error.ts"
import { appConfigTestLayer, appLayerOn, remoteAppLayerWith } from "@efftui/testing/app-layer.ts"
import {
  closeSession,
  frameShowing,
  frameWithout,
  inScope,
  mountSession,
  nextFrame,
  press,
  pressLeader,
  statusRow,
} from "@efftui/testing/app-session.ts"
import { checkoutSession, checkoutUrl, attachableTo } from "@efftui/testing/debug-session.ts"
import { onDisk } from "@efftui/testing/disk.ts"
import { framedRows } from "@efftui/testing/frames.ts"
import { attachToPausedSession, showFocused } from "@efftui/testing/populated-app.ts"
import { InSession, remoteOverSession, replaceableSession } from "@efftui/testing/remote-session.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

import { DebugControl } from "./control.ts"

Duration.seconds(20).pipe(Duration.toMillis, setDefaultTimeout)

const otherTui: Consumer = { kind: "tui", name: "efftui@1" }

const sizes = [
  { width: 160, height: 40 },
  { width: 80, height: 24 },
] as const

type Size = (typeof sizes)[number]

const framesDirectory = Config.String("EFFTUI_CLAIM_FRAMES_DIR").pipe(Config.option)

const kept = async (setup: TestRendererSetup, name: string, { width, height }: Size) => {
  const frame = await nextFrame(setup)

  await onDisk(
    Effect.gen(function* () {
      const directory = yield* framesDirectory

      if (Option.isNone(directory)) {
        return
      }

      const fs = yield* FileSystem.FileSystem

      yield* fs.makeDirectory(directory.value, { recursive: true })
      yield* fs.writeFileString(`${directory.value}/${name}-${width}x${height}.txt`, frame)
    }),
  )

  return frame
}

const embedded = async (size: Size, app = attachableTo(checkoutSession)) => {
  const scope = Scope.makeUnsafe()
  const context = await inScope(scope, Layer.build(app))
  const { setup } = await mountSession(Layer.succeedContext(context), { ...size, scope })

  await frameShowing(setup, "? help")

  return { setup, scope, authority: Context.get(context, DebugAuthority) }
}

const pausedCheckout = {
  ...checkoutSession,
  state: Stream.make(DebuggeeState.Paused({ reason: "other", location: Option.none() })).pipe(
    Stream.concat(Stream.never),
  ),
}

const remoteAuthority = debugAuthorityWithoutDependenciesLayer.pipe(
  Layer.provide([
    Layer.succeed(
      CurrentSession,
      CurrentSession.of({
        attach: Effect.fn("CurrentSession.attach")(() => Effect.succeed(pausedCheckout)),
        detach: Effect.void,
      }),
    ),
    BunCrypto.layer,
  ]),
)

const remote = async (size: Size) => {
  const scope = Scope.makeUnsafe()
  const context = await inScope(scope, Layer.build(remoteOverSession({}, remoteAuthority)))
  const app = remoteAppLayerWith(Layer.succeedContext(context), appConfigTestLayer({}))
  const { setup } = await mountSession(app, { ...size, scope })

  await frameShowing(setup, "? help")

  return {
    setup,
    scope,
    authority: Context.get(context, InSession).authority,
    remote: Context.get(context, RemoteSession),
  }
}

const modes = [
  { mode: "embedded", start: embedded },
  { mode: "client", start: remote },
] as const

const claimed = <E,>(scope: Scope.Scope, claim: Effect.Effect<unknown, E>) => inScope(scope, Effect.orDie(claim))

const controlRows = (setup: TestRendererSetup) =>
  [...framedRows(setup, "Effect Context"), ...framedRows(setup, "Effect Context · paused fiber")].slice(0, 2)

const thisTui = `tui:efftui@${process.pid}`

const pinnedHints = "q quit  ? help  ctrl+x menu"

const segments = (row: string) =>
  row
    .split(" │ ")
    .map((segment) => segment.trim())
    .filter((segment) => segment.startsWith("● "))

type Seen = {
  readonly clientsStatus: string
  readonly debug: ReadonlyArray<string>
  readonly debugStatus: string
  readonly details: ReadonlyArray<string>
}

const seen = async (setup: TestRendererSetup, name: string, size: Size, shown: string): Promise<Seen> => {
  await frameShowing(setup, shown)
  await kept(setup, `${name}-clients`, size)

  const clientsStatus = statusRow(setup) ?? ""

  await showFocused(setup, "context")
  await frameShowing(setup, "Effect Context")
  await kept(setup, `${name}-debug`, size)

  const debug = controlRows(setup)
  const debugStatus = statusRow(setup) ?? ""
  const details = framedRows(setup, "Selected service")

  await showFocused(setup, "clients")

  return { clientsStatus, debug, debugStatus, details }
}

const running = (generation: number) => ({
  state: DebuggerState.cases.Running.make({ url: checkoutUrl.href, dialect: "Cdp", pauseOnDefects: false }),
  attachmentGeneration: AttachmentGeneration.make(generation),
  pauseGeneration: PauseGeneration.make(0),
  leaseGeneration: Option.some(LeaseGeneration.make(generation)),
  authorityId: Option.some(AuthorityId.make("authority")),
  controller: Option.some({ consumer: tuiConsumer, lastSeen: DateTime.makeUnsafe(0) }),
  agentControl: false,
  agentControlSetBy: Option.none(),
})

describe("foreign TUI claims in the rendered TUI", () => {
  for (const { mode, start } of modes) {
    for (const size of sizes) {
      const at = `${mode}, ${size.width}x${size.height}`
      const wide = size.width === 160

      test(`another TUI turning agent control on is named on every surface, ${at}`, async () => {
        const { setup, scope, authority } = await start(size)

        try {
          await claimed(scope, authority.setAgentControl({ enabled: true, by: otherTui }))

          const { clientsStatus, debug, debugStatus } = await seen(
            setup,
            `${mode}-other-agent-control`,
            size,
            "agent control on",
          )

          expect([clientsStatus, debugStatus].map((row) => row.split(" │ ")[0])).toEqual([
            " ● agent control on by tui:efftui@1",
            " ● agent control on by tui:efftui@1",
          ])
          expect(debug).toEqual([
            "No debug session. Attach with ctrl+x d a.",
            "Agent control on, set by tui:efftui@1. Block with ctrl+x d g.",
          ])
        } finally {
          await closeSession()
        }
      })

      test(`another TUI holding the debugger is named, and its pause and attach keys are not offered, ${at}`, async () => {
        const { setup, scope, authority } = await start(size)

        try {
          await claimed(scope, authority.attach({ consumer: otherTui, lease: Option.none(), url: checkoutUrl }))

          const { clientsStatus, debug } = await seen(setup, `${mode}-other-lease`, size, "debugger held by")

          expect(clientsStatus).toStartWith(" ● debug paused │ ● debugger held by tui:efftui@1 │")
          expect(debug).toEqual([
            "Paused on a defect raised at payment.ts:84:12.",
            "tui:efftui@1 holds the debugger. Agent control off. Allow with ctrl+x d g.",
          ])
        } finally {
          await closeSession()
        }
      })

      test(`a lease and agent control under this TUI's label that it did not take say not this TUI, ${at}`, async () => {
        const { setup, scope, authority } = await start(size)

        try {
          await claimed(scope, authority.setAgentControl({ enabled: true, by: tuiConsumer }))
          await claimed(scope, authority.acquire(tuiConsumer))

          const { clientsStatus, debug, debugStatus, details } = await seen(setup, `${mode}-own-label`, size, "not ")

          const claims = wide
            ? [`● debugger held by ${thisTui}, not this TUI`, `● agent control on by ${thisTui}, not this TUI`]
            : ["● debugger held, not this TUI", "● agent control on, not this TUI"]

          expect([segments(clientsStatus), segments(debugStatus)]).toEqual([claims, claims])
          expect(clientsStatus).toContain(wide ? `this TUI │ ${pinnedHints}` : "this TUI │ q quit")
          expect(debug[0]).toBe("No debug session.")
          expect(debug[1]).toStartWith("tui:")
          expect(debug[1]).toContain(" holds the debugger, not this TUI. Agent control on, not by this TUI.")
          expect(debug[1]?.endsWith(" Block: ctrl+x d g")).toBe(wide)
          expect(details[0]).toBe("No debug session")
          expect(details.join("\n")).not.toContain("Attach")
        } finally {
          await closeSession()
        }
      })

      test(`agent control alone under this TUI's label says not this TUI in full, ${at}`, async () => {
        const { setup, scope, authority } = await start(size)

        try {
          await claimed(scope, authority.setAgentControl({ enabled: true, by: tuiConsumer }))

          const { clientsStatus, debug } = await seen(setup, `${mode}-own-label-agent-control`, size, "not this TUI")

          expect(clientsStatus).toStartWith(
            wide ? ` ● agent control on by ${thisTui}, not this TUI │` : " ● agent control on by tui:",
          )
          expect(clientsStatus).toContain(`, not this TUI │ ${pinnedHints}`)
          expect(debug[1]).toStartWith(`Agent control on, set by ${thisTui}, not this TUI.`)
          expect(debug[1]).toContain("ctrl+x d g")
        } finally {
          await closeSession()
        }
      })

      test(`a lease alone under this TUI's label says not this TUI in full, ${at}`, async () => {
        const { setup, scope, authority } = await start(size)

        try {
          await claimed(scope, authority.acquire(tuiConsumer))

          const { clientsStatus, debug } = await seen(setup, `${mode}-own-label-lease`, size, "not this TUI")

          expect(clientsStatus).toStartWith(
            wide ? ` ● debugger held by ${thisTui}, not this TUI │` : " ● debugger held by tui:",
          )
          expect(clientsStatus).toContain(`, not this TUI │ ${pinnedHints}`)
          expect(debug[1]).toStartWith("tui:")
          expect(debug[1]).toContain(
            wide
              ? " holds the debugger, not this TUI. Agent control off. Allow with ctrl+x d g."
              : " holds the debugger, not this TUI. Allow with ctrl+x d g.",
          )
        } finally {
          await closeSession()
        }
      })

      test(`this TUI's own toggles and attach show nothing foreign, ${at}`, async () => {
        const { setup } = await start(size)

        try {
          await pressLeader(setup)
          await press(setup, "d")
          await press(setup, "g")
          await attachToPausedSession(setup)

          const on = await seen(setup, `${mode}-own-actions`, size, "debug paused")

          await pressLeader(setup)
          await press(setup, "d")
          await press(setup, "g")
          await showFocused(setup, "context")
          await frameShowing(setup, "Agent control off.")
          await kept(setup, `${mode}-own-toggle-off-debug`, size)

          const off = controlRows(setup)[1]

          expect(on.clientsStatus).toStartWith(" ● debug paused │ q quit")
          expect(on.debug).toEqual([
            "Paused on a defect raised at payment.ts:84:12. Resume with ctrl+x d p.",
            "Agent control on. Block with ctrl+x d g.",
          ])
          expect(off).toBe("Agent control off. Allow with ctrl+x d g.")
          expect(statusRow(setup)).toStartWith(" ● debug paused │ q quit")
        } finally {
          await closeSession()
        }
      })
    }
  }

  test("another TUI's lease without an attachment leaves the details offering no attach, embedded, 80x24", async () => {
    const size = { width: 80, height: 24 } as const
    const { setup, scope, authority } = await embedded(size)

    try {
      await claimed(scope, authority.acquire(otherTui))

      const { details } = await seen(setup, "embedded-other-lease-only", size, "debugger held by")

      expect(details).toEqual([
        "No debug session",
        "Start your program with node --inspect or bun --inspect, then attach.",
        "",
      ])
    } finally {
      await closeSession()
    }
  })

  test("another TUI's running attachment leaves the details offering no pause, embedded, 80x24", async () => {
    const size = { width: 80, height: 24 } as const

    const { setup, scope, authority } = await embedded(
      size,
      attachableTo(checkoutSession, { state: DebuggeeState.Running() }),
    )

    try {
      await claimed(scope, authority.attach({ consumer: otherTui, lease: Option.none(), url: checkoutUrl }))

      const { details } = await seen(setup, "embedded-other-running", size, "debugger held by")

      expect(details).toEqual(["Running", "Pause to inspect the services of the paused fiber.", ""])
    } finally {
      await closeSession()
    }
  })

  for (const size of sizes) {
    const wide = size.width === 160

    test(`both claims beside read-only access, another version and a pause keep their meaning, ${size.width}x${size.height}`, async () => {
      const { setup, scope, authority, remote: link } = await remote(size)

      try {
        const connected = await inScope(scope, SubscriptionRef.get(link.connection))

        if (!RemoteConnection.$is("Connected")(connected)) {
          throw new Error("the TUI is not connected")
        }

        const readOnly = SessionNotAdopted.make({ port: 1, cwd: "/elsewhere", sessionCwd: "/long-directory" })

        await inScope(
          scope,
          SubscriptionRef.set(
            link.connection,
            RemoteConnection.Connected({ ...connected, version: "0.0.1", readOnly }),
          ),
        )
        await frameShowing(setup, "read-only")
        await claimed(scope, authority.setAgentControl({ enabled: true, by: { kind: "tui", name: "setter" } }))
        await claimed(
          scope,
          authority.attach({ consumer: { kind: "tui", name: "holder" }, lease: Option.none(), url: checkoutUrl }),
        )
        await frameShowing(setup, wide ? "debug paused │ ● debugger held" : "debugger held")
        await kept(setup, "client-combined-clients", size)

        const clientsStatus = statusRow(setup)

        await showFocused(setup, "context")
        await frameShowing(setup, "Paused on a defect")
        await kept(setup, "client-combined-debug", size)

        const shown = wide
          ? ` ● read-only │ ● session runs efftui 0.0.1, t… │ ● debug paused │ ● debugger held by tui:holder │ ● agent control on by tui:setter │ ${pinnedHints}`
          : " ● debugger held by tui:hol… │ ● agent control on by tui:set… │ q quit  ? help"

        expect(clientsStatus).toStartWith(shown)
        expect(statusRow(setup)).toStartWith(shown)
        expect(controlRows(setup)[1]).toBe(
          `tui:holder holds the debugger. Agent control on, set by tui:setter.${wide ? " Block with ctrl+x d g." : ""}`,
        )
      } finally {
        await closeSession()
      }
    })

    for (const { name, holder, short } of [
      { name: "long", holder: `LONG${"x".repeat(800)}`, short: "tui:LON…" },
      { name: "hostile", holder: "malicious\n\u001b[2J\u202ereversed👩‍💻", short: "tui:mal…" },
    ]) {
      test(`a ${name} claimant label leaves the claims, their fixed words and the toggle key whole, ${size.width}x${size.height}`, async () => {
        const { setup, scope, authority } = await embedded(size)

        try {
          await claimed(scope, authority.setAgentControl({ enabled: true, by: { kind: "tui", name: "setter" } }))
          await claimed(scope, authority.acquire({ kind: "tui", name: holder }))

          const { clientsStatus, debug } = await seen(setup, `embedded-${name}-label`, size, "debugger held")
          const frame = await nextFrame(setup)

          expect(segments(clientsStatus)).toEqual(
            wide
              ? [expect.stringMatching(/^● debugger held by tui:\S/), "● agent control on by tui:setter"]
              : [`● debugger held by ${short}`, "● agent control on by tui:set…"],
          )
          expect(clientsStatus).toContain(wide ? `│ ${pinnedHints}` : "│ q quit  ? help")
          expect(debug[1]).toStartWith("tui:")
          expect(debug[1]).toContain(" holds the debugger. Agent control on, ")
          expect(debug[1]).toContain(" ctrl+x d g")
          expect(frame).not.toContain("\u001b")
        } finally {
          await closeSession()
        }
      })
    }

    for (const { name, slug, holder, setter, shown } of [
      {
        name: "two other labels",
        slug: "other-labels",
        holder: { kind: "tui", name: "holder" },
        setter: { kind: "tui", name: "setter" },
        shown: wide
          ? ["● debugger held by tui:holder", "● agent control on by tui:setter"]
          : ["● debugger held by tui:hol…", "● agent control on by tui:set…"],
      },
      {
        name: "a lease under this TUI's label and another label's agent control",
        slug: "own-lease-other-setter",
        holder: tuiConsumer,
        setter: { kind: "tui", name: "setter" },
        shown: wide
          ? [`● debugger held by ${thisTui}, not this TUI`, "● agent control on by tui:setter"]
          : ["● debugger held, not this TUI", "● agent control on by tui:set…"],
      },
      {
        name: "another label's lease and agent control under this TUI's label",
        slug: "other-lease-own-setter",
        holder: { kind: "tui", name: "holder" },
        setter: tuiConsumer,
        shown: wide
          ? ["● debugger held by tui:holder", `● agent control on by ${thisTui}, not this TUI`]
          : ["● debugger held by tui:hol…", "● agent control on, not this TUI"],
      },
    ] as const) {
      test(`${name} keep a status segment each, naming who did what, on every surface, ${size.width}x${size.height}`, async () => {
        const { setup, scope, authority } = await embedded(size)

        try {
          await claimed(scope, authority.setAgentControl({ enabled: true, by: setter }))
          await claimed(scope, authority.acquire(holder))

          const { clientsStatus, debugStatus } = await seen(setup, `embedded-${slug}`, size, "debugger held")

          expect([segments(clientsStatus), segments(debugStatus)]).toEqual([shown, shown])
          expect([clientsStatus, debugStatus].every((row) => row.includes(" │ q quit"))).toBe(true)
        } finally {
          await closeSession()
        }
      })
    }

    test(`a label of combining marks leaves the claims, their fixed words and the setter's attribution whole, ${size.width}x${size.height}`, async () => {
      const { setup, scope, authority } = await embedded(size)

      try {
        await claimed(scope, authority.setAgentControl({ enabled: true, by: { kind: "tui", name: "setter" } }))
        await claimed(scope, authority.acquire({ kind: "tui", name: `e${"\u0301".repeat(800)}` }))

        const { clientsStatus, debug } = await seen(setup, "embedded-combining-label", size, "debugger held")

        expect(segments(clientsStatus)).toEqual([
          "● debugger held by tui:…",
          wide ? "● agent control on by tui:setter" : "● agent control on by tui:set…",
        ])
        expect(debug[1]).toBe(
          wide
            ? "tui:… holds the debugger. Agent control on, set by tui:setter. Block with ctrl+x d g."
            : "tui:… holds the debugger. Agent control on, not by this TUI. Block: ctrl+x d g",
        )
      } finally {
        await closeSession()
      }
    })

    test(`a late end of this TUI's earlier lease leaves its current lease its own, ${size.width}x${size.height}`, async () => {
      const scope = Scope.makeUnsafe()
      const changes = await inScope(scope, PubSub.unbounded<DebuggerUpdate>())

      const debugServices = Layer.mergeAll(
        Layer.mock(DebugAuthority)({ changes: Stream.fromPubSub(changes) }),
        Layer.mock(DebugControl)({
          attach: () =>
            Effect.succeed({
              lease: LeaseToken.make("lease"),
              leaseGeneration: Option.some(LeaseGeneration.make(2)),
              authorityId: Option.some(AuthorityId.make("authority")),
              attachmentGeneration: AttachmentGeneration.make(2),
              dialect: "Cdp" as const,
              foundPauseOnDefects: false,
            }),
        }),
      )

      const { setup } = await mountSession(debugServices.pipe(Layer.provideMerge(appLayerOn(0))), { ...size, scope })

      try {
        await frameShowing(setup, "? help")
        await pressLeader(setup)
        await press(setup, "d")
        await press(setup, "a")
        await act(() => setup.mockInput.pasteBracketedText(checkoutUrl.href))
        await press(setup, "RETURN")
        await inScope(
          scope,
          PubSub.publish(changes, {
            status: running(2),
            change: DebuggerChange.cases.Attached.make({ holder: tuiConsumer, foundPauseOnDefects: false }),
          }),
        )
        await frameShowing(setup, "debug running")
        await inScope(
          scope,
          PubSub.publish(changes, {
            status: {
              ...running(1),
              state: DebuggerState.cases.Detached.make({}),
              controller: Option.none(),
            },
            change: DebuggerChange.cases.LeaseEnded.make({
              holder: tuiConsumer,
              reason: DetachReason.cases.HolderReleased.make({}),
            }),
          }),
        )
        await frameWithout(setup, "debug running")
        await inScope(
          scope,
          PubSub.publish(changes, { status: running(2), change: DebuggerChange.cases.Resumed.make({}) }),
        )
        await showFocused(setup, "context")
        await frameShowing(setup, "debug running")
        await kept(setup, "embedded-late-lease-end-debug", size)

        expect(statusRow(setup)).toStartWith(" ● debug running │ q quit")
        expect(controlRows(setup)).toEqual([
          "Running. Pause with ctrl+x d p, or wait for a debugger statement.",
          "Agent control off. Allow with ctrl+x d g.",
        ])
      } finally {
        await closeSession()
      }
    })
  }
})

describe("a lease under this TUI's label in a session that replaced the one it attached to, in the rendered TUI", () => {
  for (const size of sizes) {
    const wide = size.width === 160

    test(`says not this TUI and offers no attach, ${size.width}x${size.height}`, async () => {
      const scope = Scope.makeUnsafe()
      const replaceable = await inScope(scope, replaceableSession(remoteAuthority))
      const app = remoteAppLayerWith(Layer.succeedContext(replaceable.remote), appConfigTestLayer({}))
      const { setup } = await mountSession(app, { ...size, scope })

      try {
        await frameShowing(setup, "? help")
        await pressLeader(setup)
        await press(setup, "d")
        await press(setup, "a")
        await act(() => setup.mockInput.pasteBracketedText(checkoutUrl.href))
        await press(setup, "RETURN")
        await frameShowing(setup, "debug paused")
        await claimed(
          scope,
          replaceable.replace((next) => next.acquire(tuiConsumer)),
        )

        const { clientsStatus, debug, details } = await seen(
          setup,
          "client-replacement-own-label-lease",
          size,
          "not this TUI",
        )

        expect(clientsStatus).toStartWith(
          wide ? ` ● debugger held by ${thisTui}, not this TUI │` : " ● debugger held by tui:",
        )
        expect(clientsStatus).toContain(`, not this TUI │ ${pinnedHints}`)
        expect(debug[0]).toBe("No debug session.")
        expect(debug[1]).toStartWith("tui:")
        expect(debug[1]).toContain(" holds the debugger, not this TUI.")
        expect(details[0]).toBe("No debug session")
        expect(details.join("\n")).not.toContain("Attach")
      } finally {
        await closeSession()
      }
    })
  }
})
