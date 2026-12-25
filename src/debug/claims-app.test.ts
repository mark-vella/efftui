import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as PubSub from "effect/PubSub"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as SubscriptionRef from "effect/SubscriptionRef"

import { BunCrypto } from "@effect/platform-bun"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState } from "@efftui/debugger/EffectDebugger.ts"
import { RemoteConnection, RemoteSession } from "@efftui/remote/RemoteSession.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { SessionNotAdopted } from "@efftui/session/error.ts"
import * as AppLayers from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import * as DebugSessions from "@efftui/testing/debug-session.ts"
import { onDisk } from "@efftui/testing/disk.ts"
import { framedRows } from "@efftui/testing/frames.ts"
import { attachToPausedSession, showFocused } from "@efftui/testing/populated-app.ts"
import * as RemoteSessions from "@efftui/testing/remote-session.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

import { DebugControl } from "./control.ts"

Duration.seconds(20).pipe(Duration.toMillis, setDefaultTimeout)

const otherTui: DebugAuthority.Consumer = { kind: "tui", name: "efftui@1" }

type Size = { readonly width: number; readonly height: number }

const sizes: ReadonlyArray<Size> = [
  { width: 160, height: 40 },
  { width: 80, height: 24 },
]

const framesDirectory = Config.String("EFFTUI_CLAIM_FRAMES_DIR").pipe(Config.option)

const kept = async (setup: TestRendererSetup, name: string, size: Size) => {
  const frame = await AppSession.nextFrame(setup)

  await onDisk(
    Effect.gen(function* () {
      const directory = yield* framesDirectory.pipe(Config.map(Option.getOrUndefined))

      if (directory === undefined) {
        return
      }

      const fs = yield* FileSystem.FileSystem

      yield* fs.makeDirectory(directory, { recursive: true })
      yield* fs.writeFileString(`${directory}/${name}-${size.width}x${size.height}.txt`, frame)
    }),
  )

  return frame
}

const embedded = async (size: Size, app = DebugSessions.attachableTo(DebugSessions.checkoutSession)) => {
  const scope = Scope.makeUnsafe()
  const context = await AppSession.inScope(scope, Layer.build(app))
  const { setup } = await AppSession.mountSession(Layer.succeedContext(context), { ...size, scope })

  await AppSession.frameShowing(setup, "? help")

  return { setup, scope, authority: Context.get(context, DebugAuthority.DebugAuthority) }
}

const pausedCheckout = {
  ...DebugSessions.checkoutSession,
  state: Stream.make(DebuggeeState.Paused({ reason: "other", location: Option.none() })).pipe(
    Stream.concat(Stream.never),
  ),
}

const remoteAuthority = DebugAuthority.debugAuthorityWithoutDependenciesLayer.pipe(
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
  const context = await AppSession.inScope(scope, Layer.build(RemoteSessions.remoteOverSession({}, remoteAuthority)))
  const app = AppLayers.remoteAppLayerWith(Layer.succeedContext(context), AppLayers.appConfigTestLayer({}))
  const { setup } = await AppSession.mountSession(app, { ...size, scope })

  await AppSession.frameShowing(setup, "? help")

  return {
    setup,
    scope,
    authority: Context.get(context, RemoteSessions.InSession).authority,
    remote: Context.get(context, RemoteSession),
  }
}

const modes = [
  { mode: "embedded", start: embedded },
  { mode: "client", start: remote },
] as const

const claimed = <E>(scope: Scope.Scope, claim: Effect.Effect<unknown, E>) =>
  AppSession.inScope(scope, Effect.orDie(claim))

const controlRows = (setup: TestRendererSetup) =>
  Array.take([...framedRows(setup, "Effect Context"), ...framedRows(setup, "Effect Context · paused fiber")], 2)

const thisTui = `tui:efftui@${process.pid}`

const pinnedHints = "q quit  ? help  ctrl+x menu"

const segments = Function.flow(String.split(" │ "), Array.map(String.trim), Array.filter(String.startsWith("● ")))

type Seen = {
  readonly clientsStatus: string
  readonly debug: ReadonlyArray<string>
  readonly debugStatus: string
  readonly details: ReadonlyArray<string>
}

const seen = async (
  setup: TestRendererSetup,
  view: { readonly name: string; readonly size: Size; readonly shown: string },
): Promise<Seen> => {
  const { name, size, shown } = view

  await AppSession.frameShowing(setup, shown)
  await kept(setup, `${name}-clients`, size)

  const clientsStatus = AppSession.statusRow(setup) ?? ""

  await showFocused(setup, "context")
  await AppSession.frameShowing(setup, "Effect Context")
  await kept(setup, `${name}-debug`, size)

  const debug = controlRows(setup)
  const debugStatus = AppSession.statusRow(setup) ?? ""
  const details = framedRows(setup, "Selected service")

  await showFocused(setup, "clients")

  return { clientsStatus, debug, debugStatus, details }
}

const running = (generation: number) => ({
  state: DebugAuthority.DebuggerState.cases.Running.make({
    url: DebugSessions.checkoutUrl.href,
    dialect: "Cdp",
    pauseOnDefects: false,
  }),
  attachmentGeneration: DebugAuthority.AttachmentGeneration.make(generation),
  pauseGeneration: DebugAuthority.PauseGeneration.make(0),
  leaseGeneration: Option.some(DebugAuthority.LeaseGeneration.make(generation)),
  authorityId: Option.some(DebugAuthority.AuthorityId.make("authority")),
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

          const { clientsStatus, debug, debugStatus } = await seen(setup, {
            name: `${mode}-other-agent-control`,
            size,
            shown: "agent control on",
          })

          expect(Array.map([clientsStatus, debugStatus], (row) => row.split(" │ ")[0])).toEqual([
            " ● agent control on by tui:efftui@1",
            " ● agent control on by tui:efftui@1",
          ])
          expect(debug).toEqual([
            "No debug session. Attach with ctrl+x d a.",
            "Agent control on, set by tui:efftui@1. Block with ctrl+x d g.",
          ])
        } finally {
          await AppSession.closeSession()
        }
      })

      test(`another TUI holding the debugger is named, and its pause and attach keys are not offered, ${at}`, async () => {
        const { setup, scope, authority } = await start(size)

        try {
          await claimed(
            scope,
            authority.attach({ consumer: otherTui, lease: Option.none(), url: DebugSessions.checkoutUrl }),
          )

          const { clientsStatus, debug } = await seen(setup, {
            name: `${mode}-other-lease`,
            size,
            shown: "debugger held by",
          })

          expect(clientsStatus).toStartWith(" ● debug paused │ ● debugger held by tui:efftui@1 │")
          expect(debug).toEqual([
            "Paused on a defect raised at payment.ts:84:12.",
            "tui:efftui@1 holds the debugger. Agent control off. Allow with ctrl+x d g.",
          ])
        } finally {
          await AppSession.closeSession()
        }
      })

      test(`a lease and agent control under this TUI's label that it did not take say not this TUI, ${at}`, async () => {
        const { setup, scope, authority } = await start(size)

        try {
          await claimed(scope, authority.setAgentControl({ enabled: true, by: tuiConsumer }))
          await claimed(scope, authority.acquire(tuiConsumer))

          const { clientsStatus, debug, debugStatus, details } = await seen(setup, {
            name: `${mode}-own-label`,
            size,
            shown: "not ",
          })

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
          expect(Array.join(details, "\n")).not.toContain("Attach")
        } finally {
          await AppSession.closeSession()
        }
      })

      test(`agent control alone under this TUI's label says not this TUI in full, ${at}`, async () => {
        const { setup, scope, authority } = await start(size)

        try {
          await claimed(scope, authority.setAgentControl({ enabled: true, by: tuiConsumer }))

          const { clientsStatus, debug } = await seen(setup, {
            name: `${mode}-own-label-agent-control`,
            size,
            shown: "not this TUI",
          })

          expect(clientsStatus).toStartWith(
            wide ? ` ● agent control on by ${thisTui}, not this TUI │` : " ● agent control on by tui:",
          )
          expect(clientsStatus).toContain(`, not this TUI │ ${pinnedHints}`)
          expect(debug[1]).toStartWith(`Agent control on, set by ${thisTui}, not this TUI.`)
          expect(debug[1]).toContain("ctrl+x d g")
        } finally {
          await AppSession.closeSession()
        }
      })

      test(`a lease alone under this TUI's label says not this TUI in full, ${at}`, async () => {
        const { setup, scope, authority } = await start(size)

        try {
          await claimed(scope, authority.acquire(tuiConsumer))

          const { clientsStatus, debug } = await seen(setup, {
            name: `${mode}-own-label-lease`,
            size,
            shown: "not this TUI",
          })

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
          await AppSession.closeSession()
        }
      })

      test(`this TUI's own toggles and attach show nothing foreign, ${at}`, async () => {
        const { setup } = await start(size)

        try {
          await AppSession.pressLeader(setup)
          await AppSession.press(setup, "d")
          await AppSession.press(setup, "g")
          await attachToPausedSession(setup)

          const on = await seen(setup, { name: `${mode}-own-actions`, size, shown: "debug paused" })

          await AppSession.pressLeader(setup)
          await AppSession.press(setup, "d")
          await AppSession.press(setup, "g")
          await showFocused(setup, "context")
          await AppSession.frameShowing(setup, "Agent control off.")
          await kept(setup, `${mode}-own-toggle-off-debug`, size)

          const off = controlRows(setup)[1]

          expect(on.clientsStatus).toStartWith(" ● debug paused │ q quit")
          expect(on.debug).toEqual([
            "Paused on a defect raised at payment.ts:84:12. Resume with ctrl+x d p.",
            "Agent control on. Block with ctrl+x d g.",
          ])
          expect(off).toBe("Agent control off. Allow with ctrl+x d g.")
          expect(AppSession.statusRow(setup)).toStartWith(" ● debug paused │ q quit")
        } finally {
          await AppSession.closeSession()
        }
      })
    }
  }

  test("another TUI's lease without an attachment leaves the details offering no attach, embedded, 80x24", async () => {
    const size = { width: 80, height: 24 } as const
    const { setup, scope, authority } = await embedded(size)

    try {
      await claimed(scope, authority.acquire(otherTui))

      const { details } = await seen(setup, { name: "embedded-other-lease-only", size, shown: "debugger held by" })

      expect(details).toEqual([
        "No debug session",
        "Start your program with node --inspect or bun --inspect, then attach.",
        "",
      ])
    } finally {
      await AppSession.closeSession()
    }
  })

  test("another TUI's running attachment leaves the details offering no pause, embedded, 80x24", async () => {
    const size = { width: 80, height: 24 } as const

    const { setup, scope, authority } = await embedded(
      size,
      DebugSessions.attachableTo(DebugSessions.checkoutSession, { state: DebuggeeState.Running() }),
    )

    try {
      await claimed(
        scope,
        authority.attach({ consumer: otherTui, lease: Option.none(), url: DebugSessions.checkoutUrl }),
      )

      const { details } = await seen(setup, { name: "embedded-other-running", size, shown: "debugger held by" })

      expect(details).toEqual(["Running", "Pause to inspect the services of the paused fiber.", ""])
    } finally {
      await AppSession.closeSession()
    }
  })

  for (const size of sizes) {
    const wide = size.width === 160

    test(`both claims beside read-only access, another version and a pause keep their meaning, ${size.width}x${size.height}`, async () => {
      const { setup, scope, authority, remote: link } = await remote(size)

      try {
        const connected = await AppSession.inScope(scope, SubscriptionRef.get(link.connection))

        if (!RemoteConnection.$is("Connected")(connected)) {
          throw new Error("the TUI is not connected")
        }

        const readOnly = SessionNotAdopted.make({ port: 1, cwd: "/elsewhere", sessionCwd: "/long-directory" })

        await AppSession.inScope(
          scope,
          SubscriptionRef.set(
            link.connection,
            RemoteConnection.Connected({ ...connected, version: "0.0.1", readOnly }),
          ),
        )
        await AppSession.frameShowing(setup, "read-only")
        await claimed(scope, authority.setAgentControl({ enabled: true, by: { kind: "tui", name: "setter" } }))
        await claimed(
          scope,
          authority.attach({
            consumer: { kind: "tui", name: "holder" },
            lease: Option.none(),
            url: DebugSessions.checkoutUrl,
          }),
        )
        await AppSession.frameShowing(setup, wide ? "debug paused │ ● debugger held" : "debugger held")
        await kept(setup, "client-combined-clients", size)

        const clientsStatus = AppSession.statusRow(setup)

        await showFocused(setup, "context")
        await AppSession.frameShowing(setup, "Paused on a defect")
        await kept(setup, "client-combined-debug", size)

        const shown = wide
          ? ` ● read-only │ ● session runs efftui 0.0.1, t… │ ● debug paused │ ● debugger held by tui:holder │ ● agent control on by tui:setter │ ${pinnedHints}`
          : " ● debugger held by tui:hol… │ ● agent control on by tui:set… │ q quit  ? help"

        expect(clientsStatus).toStartWith(shown)
        expect(AppSession.statusRow(setup)).toStartWith(shown)
        expect(controlRows(setup)[1]).toBe(
          `tui:holder holds the debugger. Agent control on, set by tui:setter.${wide ? " Block with ctrl+x d g." : ""}`,
        )
      } finally {
        await AppSession.closeSession()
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

          const { clientsStatus, debug } = await seen(setup, {
            name: `embedded-${name}-label`,
            size,
            shown: "debugger held",
          })

          const frame = await AppSession.nextFrame(setup)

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
          await AppSession.closeSession()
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

          const { clientsStatus, debugStatus } = await seen(setup, {
            name: `embedded-${slug}`,
            size,
            shown: "debugger held",
          })

          expect([segments(clientsStatus), segments(debugStatus)]).toEqual([shown, shown])
          expect(Array.every([clientsStatus, debugStatus], String.includes(" │ q quit"))).toBe(true)
        } finally {
          await AppSession.closeSession()
        }
      })
    }

    test(`a label of combining marks leaves the claims, their fixed words and the setter's attribution whole, ${size.width}x${size.height}`, async () => {
      const { setup, scope, authority } = await embedded(size)

      try {
        await claimed(scope, authority.setAgentControl({ enabled: true, by: { kind: "tui", name: "setter" } }))
        await claimed(scope, authority.acquire({ kind: "tui", name: `e${"\u0301".repeat(800)}` }))

        const { clientsStatus, debug } = await seen(setup, {
          name: "embedded-combining-label",
          size,
          shown: "debugger held",
        })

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
        await AppSession.closeSession()
      }
    })

    test(`a late end of this TUI's earlier lease leaves its current lease its own, ${size.width}x${size.height}`, async () => {
      const scope = Scope.makeUnsafe()
      const changes = await AppSession.inScope(scope, PubSub.unbounded<DebugAuthority.DebuggerUpdate>())

      const debugServices = Layer.mergeAll(
        Layer.mock(DebugAuthority.DebugAuthority)({ changes: Stream.fromPubSub(changes) }),
        Layer.mock(DebugControl)({
          attach: () =>
            Effect.succeed({
              lease: DebugAuthority.LeaseToken.make("lease"),
              leaseGeneration: Option.some(DebugAuthority.LeaseGeneration.make(2)),
              authorityId: Option.some(DebugAuthority.AuthorityId.make("authority")),
              attachmentGeneration: DebugAuthority.AttachmentGeneration.make(2),
              dialect: "Cdp" as const,
              foundPauseOnDefects: false,
            }),
        }),
      )

      const { setup } = await AppSession.mountSession(debugServices.pipe(Layer.provideMerge(AppLayers.appLayerOn(0))), {
        ...size,
        scope,
      })

      try {
        await AppSession.frameShowing(setup, "? help")
        await AppSession.pressLeader(setup)
        await AppSession.press(setup, "d")
        await AppSession.press(setup, "a")
        await AppSession.paste(setup, DebugSessions.checkoutUrl.href)
        await AppSession.press(setup, "RETURN")
        await AppSession.inScope(
          scope,
          PubSub.publish(changes, {
            status: running(2),
            change: DebugAuthority.DebuggerChange.cases.Attached.make({
              holder: tuiConsumer,
              foundPauseOnDefects: false,
            }),
          }),
        )
        await AppSession.frameShowing(setup, "debug running")
        await AppSession.inScope(
          scope,
          PubSub.publish(changes, {
            status: {
              ...running(1),
              state: DebugAuthority.DebuggerState.cases.Detached.make({}),
              controller: Option.none(),
            },
            change: DebugAuthority.DebuggerChange.cases.LeaseEnded.make({
              holder: tuiConsumer,
              reason: DebugAuthority.DetachReason.cases.HolderReleased.make({}),
            }),
          }),
        )
        await AppSession.frameWithout(setup, "debug running")
        await AppSession.inScope(
          scope,
          PubSub.publish(changes, { status: running(2), change: DebugAuthority.DebuggerChange.cases.Resumed.make({}) }),
        )
        await showFocused(setup, "context")
        await AppSession.frameShowing(setup, "debug running")
        await kept(setup, "embedded-late-lease-end-debug", size)

        expect(AppSession.statusRow(setup)).toStartWith(" ● debug running │ q quit")
        expect(controlRows(setup)).toEqual([
          "Running. Pause with ctrl+x d p, or wait for a debugger statement.",
          "Agent control off. Allow with ctrl+x d g.",
        ])
      } finally {
        await AppSession.closeSession()
      }
    })
  }
})

describe("a lease under this TUI's label in a session that replaced the one it attached to, in the rendered TUI", () => {
  for (const size of sizes) {
    const wide = size.width === 160

    test(`says not this TUI and offers no attach, ${size.width}x${size.height}`, async () => {
      const scope = Scope.makeUnsafe()
      const replaceable = await AppSession.inScope(scope, RemoteSessions.replaceableSession(remoteAuthority))

      const app = AppLayers.remoteAppLayerWith(
        Layer.succeedContext(replaceable.remote),
        AppLayers.appConfigTestLayer({}),
      )

      const { setup } = await AppSession.mountSession(app, { ...size, scope })

      try {
        await AppSession.frameShowing(setup, "? help")
        await AppSession.pressLeader(setup)
        await AppSession.press(setup, "d")
        await AppSession.press(setup, "a")
        await AppSession.paste(setup, DebugSessions.checkoutUrl.href)
        await AppSession.press(setup, "RETURN")
        await AppSession.frameShowing(setup, "debug paused")
        await claimed(
          scope,
          replaceable.replace((next) => next.acquire(tuiConsumer)),
        )

        const { clientsStatus, debug, details } = await seen(setup, {
          name: "client-replacement-own-label-lease",
          size,
          shown: "not this TUI",
        })

        expect(clientsStatus).toStartWith(
          wide ? ` ● debugger held by ${thisTui}, not this TUI │` : " ● debugger held by tui:",
        )
        expect(clientsStatus).toContain(`, not this TUI │ ${pinnedHints}`)
        expect(debug[0]).toBe("No debug session.")
        expect(debug[1]).toStartWith("tui:")
        expect(debug[1]).toContain(" holds the debugger, not this TUI.")
        expect(details[0]).toBe("No debug session")
        expect(Array.join(details, "\n")).not.toContain("Attach")
      } finally {
        await AppSession.closeSession()
      }
    })
  }
})
