import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import { layoutOf } from "@efftui/release/layout.ts"
import type { Layout } from "@efftui/release/layout.ts"
import { readRootPackage } from "@efftui/release/model.ts"
import { stage } from "@efftui/release/stage.ts"
import type { Target } from "@efftui/release/targets.ts"

export type Behaviour = "works" | "doctor fails" | "exits before rendering" | "session stop fails"

const failsToRender = 'echo "renderer: failed to load" >&2; exit 1'

const rendersUntilKey = (log: string) =>
  Function.pipe(
    `
|PATH=/usr/bin:/bin
|    port=$(sed -n 's/.*"port":\\([0-9]*\\).*/\\1/p' "$XDG_CONFIG_HOME/efftui/config.json")
|    stty raw -echo
|    printf 'Server listening on port %s\\r\\n' "$port"
|    key=$(dd bs=1 count=1 2>/dev/null)
|    printf '[tui read %s]\\n' "$key" >> '${log}'
|    printf 'session 1 still collecting at http://127.0.0.1:1\\r\\n'
`,
    String.stripMargin,
    String.trim,
  )

const tui = (behaviour: Behaviour, log: string) =>
  behaviour === "exits before rendering" ? failsToRender : rendersUntilKey(log)

/**
 * A POSIX sh efftui that appends each invocation's arguments to `log`. With no arguments it emulates the TUI: it shows
 * `Server listening on port <server.port>` from its config file, reads one key in raw mode, records it, and exits
 * saying where the session still collects.
 */
const stubBinary = (input: { readonly version: string; readonly behaviour: Behaviour; readonly log: string }) =>
  Function.pipe(
    `
|#!/bin/sh
|printf '[%s]\\n' "$*" >> '${input.log}'
|case "$1" in
|  --version) echo "efftui v${input.version}" ;;
|  doctor)
|    echo "efftui v${input.version}"
|    echo "platform: stub"
|    ${input.behaviour === "doctor fails" ? 'echo "renderer: failed" >&2; exit 1' : 'echo "renderer: loaded"'}
|    ;;
|  session)
|    ${input.behaviour === "session stop fails" ? 'echo "no session answered" >&2; exit 1' : `echo '{"_tag":"Stopped","port":1,"id":"stub","pid":1,"forced":false}'`}
|    ;;
|  "")
|    ${tui(input.behaviour, input.log)}
|    ;;
|  *) echo "stub efftui $*" ;;
|esac
`,
    String.stripMargin,
    String.trimStart,
  )

/** The file the stub binaries staged in `layout` append their invocations to. */
export const invocationLog = (layout: Layout) => `${layout.root}/stub/invocations.log`

const repositoryRoot = (path: Path.Path) => path.resolve(import.meta.dirname, "..", "..", "..")

const encodePackageJson = Schema.encodeEffect(Schema.fromJsonString(Schema.JsonObject, { space: 2 }))

const stubNotices = "THIRD-PARTY NOTICES for the stub\n"

const stubLicenses = [
  { file: "bun/LICENSE", text: "the stub Bun license\n" },
  { file: "bun/vendor/zlib/LICENSE", text: "the stub zlib license\n" },
  { file: "effectrc/LICENSE", text: "the stub license of a development tool\n" },
]

/**
 * A scoped temporary checkout at `version`: the release fields of package.json, LICENSE, README.md, the agent skills
 * and the launcher source, copied from this repository, and a stub `licenses/` tree.
 */
export const stubCheckout = Effect.fnUntraced(function* (version: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const source = yield* layoutOf(repositoryRoot(path))
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-release-" })
  const layout = yield* layoutOf(root)

  const pkg = {
    name: "@markvella/efftui",
    version,
    description: "A terminal UI for Effect Dev Tools",
    private: true,
    license: "MIT",
    repository: { type: "git", url: "git+https://github.com/mark-vella/efftui.git" },
    homepage: "https://github.com/mark-vella/efftui#readme",
    bugs: { url: "https://github.com/mark-vella/efftui/issues" },
  }

  const packageJson = yield* encodePackageJson(pkg).pipe(Effect.orDie)

  yield* fs.makeDirectory(path.dirname(layout.launcherSource), { recursive: true })
  yield* fs.writeFileString(layout.packageJson, `${packageJson}\n`)
  yield* fs.copyFile(source.license, layout.license)
  yield* fs.copyFile(source.readme, layout.readme)
  yield* fs.copy(source.skills, layout.skills)
  yield* fs.copyFile(source.launcherSource, layout.launcherSource)

  yield* Effect.forEach(
    stubLicenses,
    (license) =>
      fs
        .makeDirectory(path.dirname(path.join(root, "licenses", license.file)), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(path.join(root, "licenses", license.file), license.text))),
    { concurrency: 1, discard: true },
  )

  return layout
})

export const stageStub = Effect.fnUntraced(function* (
  layout: Layout,
  input: {
    readonly target: Target
    readonly behaviour?: Behaviour | undefined
  },
) {
  const { target, behaviour = "works" } = input

  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const pkg = yield* readRootPackage(layout.packageJson)
  const binary = path.join(layout.root, "stub", target.id, "efftui")

  yield* fs.makeDirectory(path.dirname(binary), { recursive: true })
  yield* fs.writeFileString(binary, stubBinary({ version: pkg.version, behaviour, log: invocationLog(layout) }))

  return yield* stage({ layout, pkg, target, binary, notices: stubNotices })
})
