import { expect, setDefaultTimeout, spyOn, test } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Duration from "effect/Duration"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as String from "effect/String"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { appConfigTestLayer, appLayerWith } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { onDisk, temporaryDirectory } from "@efftui/testing/disk.ts"
import { pickFreePort } from "@efftui/testing/free-port.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

import { appConfigLayer } from "./AppConfig.ts"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const roomForAnyPath = 400

type StartApp = (layer: AppLayer, options?: Parameters<typeof AppSession.mountSession>[1]) => Promise<TestRendererSetup>

const appWithConfigFile = async (contents: string, start: StartApp) => {
  const { path: configHome, scope } = await temporaryDirectory({ "efftui/config.json": contents })
  const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_CONFIG_HOME: configHome }))
  const layer = appLayerWith(appConfigLayer.pipe(Layer.provideMerge(environment)))
  const setup = await start(layer, { scope, width: roomForAnyPath })

  return { setup, configFile: `${configHome}/efftui/config.json` }
}

const startAppWithConfigFile = (contents: string) => appWithConfigFile(contents, AppSession.startSession)

const problemText = (setup: TestRendererSetup) => {
  const rows = setup.captureCharFrame().trimEnd().split("\n")
  const first = rows.findIndex((row) => row.includes("Could not load"))

  return Function.pipe(rows.slice(first, -1), Array.map(String.trim), Array.join(" "))
}

const fileContents = (file: string) => onDisk(FileSystem.FileSystem.use((fs) => fs.readFileString(file)))

test.each([
  [140, "an unknown key", '"pane_nexx": "n"', 'Expected no excess property at ["keybinds"]["pane_nexx"]'],
  [
    80,
    "an upper-case key without shift",
    '"tracer_reset": "R"',
    'Expected lower-case key names; write "R" as "shift+r" at ["keybinds"]["tracer_reset"]',
  ],
])(
  "at %i columns, a file with %s starts the app on the defaults and shows all of why the file was ignored",
  async (width, _, keybind, issue) => {
    const { setup, configFile } = await appWithConfigFile(
      `{ "keybinds": { ${keybind}, "leader": "ctrl+a" } }`,
      (layer, options) => AppSession.startSession(layer, { ...options, width }),
    )

    expect(problemText(setup).replaceAll(" ", "")).toBe(
      `Could not load ${configFile}; using the default settings. ${issue}. Check the file and restart efftui after correcting it.`.replaceAll(
        " ",
        "",
      ),
    )
    expect(AppSession.statusRow(setup)).toContain("ctrl+x menu")
  },
)

test.each([
  [
    "an unfinished leader key",
    "leader",
    'Expected exactly one key for the leader, such as "ctrl+x" or "space" at ["keybinds"]["leader"]',
  ],
  [
    "a command key the keymap cannot parse",
    "pane_next",
    'Use a key or key sequence, such as "ctrl+x", "tab" or "<leader>pm" at ["keybinds"]["pane_next"]',
  ],
])(
  "%s starts the app on the default keys, says which key was ignored, and the keymap reports nothing",
  async (_, binding, issue) => {
    const consoleErrors = spyOn(console, "error")
    const { setup, configFile } = await startAppWithConfigFile(`{ "keybinds": { "${binding}": "ctrl+" } }`)
    const keymapErrors = [...consoleErrors.mock.calls]

    consoleErrors.mockRestore()

    expect(problemText(setup)).toBe(
      `Could not load ${configFile}; using the default settings. ${issue}. Check the file and restart efftui after correcting it.`,
    )
    expect(AppSession.statusRow(setup)).toContain("ctrl+x menu  j/k select  s start/stop")
    expect(keymapErrors).toEqual([])
  },
)

test("the leader key from the file opens the leader menu and is shown in the status line", async () => {
  const { setup } = await startAppWithConfigFile(`{ "keybinds": { "leader": "ctrl+a" } }`)

  expect(AppSession.statusRow(setup)).toContain("ctrl+a menu")

  await AppSession.press(setup, "a", { ctrl: true })
  await AppSession.frameShowing(setup, "╭─ ctrl+a ─")

  expect(setup.captureCharFrame()).toContain("│ p  +Sections ")
  expect(setup.captureCharFrame()).not.toContain("Could not load")
})

test("an upper-case leader key from the file is kept and opens the leader menu", async () => {
  const { setup } = await startAppWithConfigFile(`{ "keybinds": { "leader": "ctrl+A" } }`)

  expect(setup.captureCharFrame()).not.toContain("Could not load")

  await AppSession.press(setup, "a", { ctrl: true })
  await AppSession.frameShowing(setup, "│ p  +Sections ")
})

test("the Metrics pane starts polling at the file's interval and steps from it", async () => {
  const { setup } = await startAppWithConfigFile(`{ "metrics": { "pollInterval": 2000 } }`)

  await AppSession.press(setup, "]")
  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "│ Idle - no active client · 0 series · every 2s ")
  await AppSession.press(setup, "-")
  await AppSession.frameShowing(setup, "│ Idle - no active client · 0 series · every 1s ")
})

test("the server starts on the file's port", async () => {
  const port = await pickFreePort()
  const { setup } = await startAppWithConfigFile(`{ "server": { "port": ${port} } }`)

  await AppSession.press(setup, "s")
  await AppSession.frameShowing(setup, `server listening on :${port}`)
})

test("a theme in the file draws the panes, the text and the status line in its palette", async () => {
  const { setup } = await startAppWithConfigFile(`{ "theme": "github-light" }`)

  await AppSession.frameShowing(setup, "efftui")

  expect(AppSession.colorsOf(setup, "Server stopped")).toEqual({ fg: [134, 90, 0, 255], bg: [255, 255, 255, 255] })
  expect(AppSession.colorsOf(setup, "efftui")).toEqual({ fg: [8, 95, 198, 255], bg: [255, 255, 255, 255] })
  expect(AppSession.colorsOf(setup, "server stopped")).toEqual({ fg: [134, 90, 0, 255], bg: [255, 255, 255, 255] })
  expect(AppSession.colorsOf(setup, " quit")).toEqual({ fg: [92, 99, 108, 255], bg: [246, 248, 250, 255] })
})

test("a theme in the file draws even the first frame in its palette", async () => {
  const { setup } = await appWithConfigFile(
    `{ "theme": "github-light" }`,
    async (layer, options) => (await AppSession.mountSession(layer, options)).setup,
  )

  await setup.renderOnce()

  expect(AppSession.colorsOf(setup, "efftui")).toEqual({ fg: [8, 95, 198, 255], bg: [255, 255, 255, 255] })

  await AppSession.frameShowing(setup, "Server stopped")

  expect(AppSession.colorsOf(setup, "Server stopped")).toEqual({ fg: [134, 90, 0, 255], bg: [255, 255, 255, 255] })
})

test("a theme chosen with ctrl+x t paints the app without changing the config file", async () => {
  const contents = `{ "theme": "github-light" }`
  const { setup, configFile } = await startAppWithConfigFile(contents)

  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "t")
  await AppSession.press(setup, "ARROW_DOWN")
  await AppSession.press(setup, "RETURN")

  expect(AppSession.colorsOf(setup, "Server stopped")).toEqual({ fg: [250, 189, 47, 255], bg: [40, 40, 40, 255] })
  expect(await fileContents(configFile)).toBe(contents)
})

test("remapped section, view and pane keys drive both the behaviour and every legend and hint, and the defaults stop acting", async () => {
  const keybinds = { surface_next: "n", view_next: "w", pane_next: "ctrl+o" }

  const setup = await appConfigTestLayer({ keybinds }).pipe(
    appLayerWith,
    AppSession.startSession({ width: 140, height: 24 }),
  )

  const rows = () => setup.captureCharFrame().split("\n")
  const sectionLegend = rows()[1]?.trimEnd().split("  ").at(-1)?.trim()
  const clientsHints = AppSession.statusRow(setup)

  await AppSession.press(setup, "o", { ctrl: true })

  const detailsBorder = AppSession.colorsOf(setup, "Selected client")?.fg

  await AppSession.press(setup, "]")

  const afterOldKey = rows()[4]

  await AppSession.press(setup, "n")

  const tracerTitle = rows()[4]

  await AppSession.press(setup, "v")

  const afterOldViewKey = rows()[4]

  await AppSession.press(setup, "w")

  expect([
    sectionLegend,
    clientsHints,
    detailsBorder,
    afterOldKey,
    tracerTitle,
    afterOldViewKey,
    rows()[4],
    rows()[2]?.trimEnd().split("  ").at(-1)?.trim(),
    AppSession.statusRow(setup),
  ]).toEqual([
    "[ n section",
    " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy  o location  ctrl+o/shift+tab pane  [/n section",
    [122, 162, 247, 255],
    expect.stringMatching(/^┌─ Clients ─+┐┌─ Selected client ─+┐$/),
    expect.stringMatching(/^┌─ Tree · newest first ─/),
    expect.stringMatching(/^┌─ Tree · newest first ─/),
    expect.stringMatching(/^┌─ Operations · by span name ─/),
    "w shift+v view 2/5",
    " q quit  ? help  ctrl+x menu  w view  j/k scroll  y copy  o location  ctrl+o/shift+tab pane  [/n section",
  ])
})

for (const retired of ["list_down", "timeline_details_down", "timeline_details_up"]) {
  test(`a file naming the retired ${retired} key starts the app on the defaults and says which key it ignored`, async () => {
    const { setup, configFile } = await startAppWithConfigFile(`{ "keybinds": { "${retired}": "j" } }`)

    expect(problemText(setup)).toBe(
      `Could not load ${configFile}; using the default settings. Expected no excess property at ["keybinds"]["${retired}"]. Check the file and restart efftui after correcting it.`,
    )
    expect(AppSession.statusRow(setup)).toContain("ctrl+x menu  j/k select  s start/stop")
  })
}
