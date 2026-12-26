#!/usr/bin/env node
/**
 * Proves that every gate still refuses bad code.
 *
 * Reads the fixtures in `tools/gate/fixtures/` (the reference's) and `tools/fence/` (the project's own), plants them
 * in the project, runs `tsrs`, `oxlint`, `oxfmt`, `tla` and `vitest`, and compares what every planted file got with
 * what its fixture says. It always removes what it planted.
 *
 * A fixture is one `.ts` file with one or more planted files in it:
 *
 *   // at: ./bad.ts                         `./` is this fixture's own directory. `packages/{probe}/src/a.ts` is a repo path.
 *   // expect: effectrc/no-instanceof x2    Must be reported, exactly twice. Without `x2`, at least once.
 *   // accept: effectrc/no-instanceof       Must not be reported. `everything` means no tool reports anything.
 *
 * Several names go on one line with commas, or on a line each.
 *
 * A name is a lint rule as `oxlint.config.ts` writes it, `effect/<diagnostic>`, `TS<code>`, `oxfmt`, `tla`, `vitest` for
 * a failed test, or `vitest/uncollected` for a test file that no project in `vitest.config.ts` runs.
 *
 * `fixtures/test-runner.ts` is skipped when `package.json` has no `vitest`, because the project kept another runner.
 *
 * In a path or a body, `{probe}` is this run's unique id and `{package}` is the root package's name.
 *
 * It also fails when a rule has no fixture: every `effectrc/*` rule needs an `expect` and an `accept`, and every rule
 * that `oxlint.config.ts` names in a local entry needs one of either in `tools/fence/`.
 */

import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"

import projectConfig from "../../oxlint.config.ts"
import manifest from "../../package.json" with { type: "json" }
import { reference } from "../oxlint/config.ts"

const EVERYTHING = "everything"
const TLA_INVARIANT_VIOLATED = 12
const TEST_RUNNER_FIXTURE = "test-runner.ts"
const WORKSPACE_TEST = "test/workspace.test.ts"
const LINT_FLAGS = ["--type-aware", "--deny-warnings", "--disable-nested-config", "--format", "json"]

interface Expectation {
  readonly count: number | undefined
  readonly name: string
}

interface PlantedFile {
  readonly accept: ReadonlyArray<string>
  readonly body: string
  readonly expect: ReadonlyArray<Expectation>
  readonly fixture: string
  /** Relative to the project root, with forward slashes, as every tool prints it. */
  readonly path: string
}

class FenceError extends Schema.TaggedError<FenceError, { readonly brand: unique symbol }>()("FenceError", {
  reason: Schema.String,
}) {}

const decodeLintOutput = Schema.Struct({
  diagnostics: Schema.Array(
    Schema.Struct({ code: Schema.optional(Schema.String), filename: Schema.optional(Schema.String) }),
  ),
}).pipe(Schema.fromJsonString, Schema.decodeUnknownEffect)

const decodeTestOutput = Schema.Struct({
  testResults: Schema.Array(
    Schema.Struct({
      assertionResults: Schema.Array(
        Schema.Struct({ failureMessages: Schema.Array(Schema.String), status: Schema.String }),
      ),
      name: Schema.String,
    }),
  ),
}).pipe(Schema.fromJsonString, Schema.decodeUnknownEffect)

const listItems = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  lines
    .flatMap((line) => line.split(","))
    .map((item) => item.trim())
    .filter((item) => item !== "")

const headerLines = (section: string, key: string): ReadonlyArray<string> =>
  Array.from(section.matchAll(new RegExp(String.raw`^// ${key}: (.+)$`, "gm")), ([, value = ""]) => value)

const parseExpectation = (item: string): Expectation => {
  const [name = item, count] = item.split(/ x(?=\d+$)/)

  return { count: count === undefined ? undefined : Number(count), name }
}

const parseFixture = (fixture: string, text: string, probe: string): ReadonlyArray<PlantedFile> =>
  text
    .replaceAll("{probe}", probe)
    .replaceAll("{package}", manifest.name)
    .split(/^(?=\/\/ at: )/m)
    .filter((section) => section.startsWith("// at: "))
    .map((section) => ({
      accept: listItems(headerLines(section, "accept")),
      body: `${section.replaceAll(/^\/\/ (?:at|expect|accept): .*\n/gm, "").trim()}\n`,
      expect: listItems(headerLines(section, "expect")).map(parseExpectation),
      fixture,
      path: (headerLines(section, "at")[0] ?? "").replace(/^\.\//, `${probe}/${fixture.replace(/\.ts$/, "")}/`),
    }))

const readFixtures = Effect.fn("fence.readFixtures")(function* (directory: string, probe: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  if (!(yield* fs.exists(directory))) return []

  const names = (yield* fs.readDirectory(directory)).filter((name) => name.endsWith(".ts")).toSorted()

  const planted = yield* Effect.forEach(
    names,
    (name) => Effect.map(fs.readFileString(path.join(directory, name)), (text) => parseFixture(name, text, probe)),
    { concurrency: 8 },
  )

  return planted.flat()
})

const runTool = Effect.fn("fence.runTool")(function* (root: string, name: string, args: ReadonlyArray<string>) {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  // The binary itself: a package manager would see a planted package.json and start an install.
  const handle = yield* spawner.spawn(
    ChildProcess.make(path.join(root, "node_modules/.bin", name), args, { cwd: root, forceKillAfter: "5 seconds" }),
  )

  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
      handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
      handle.exitCode,
    ],
    { concurrency: 3 },
  )

  return { exitCode: Number(exitCode), output: `${stdout}${stderr}`, stdout }
}, Effect.scoped)

/** `effectrc(no-instanceof)` → `effectrc/no-instanceof`. Core rules carry no prefix in the config. */
const ruleName = (code: string): string =>
  code.replace(/^([\w@-]+)\((.+)\)$/, (_, plugin: string, rule: string) =>
    plugin === "eslint" ? rule : `${plugin}/${rule}`,
  )

type Finding = readonly [file: string, name: string]

const lintFindings = Effect.fn("fence.lintFindings")(function* (root: string, files: ReadonlyArray<string>) {
  const { exitCode, output, stdout } = yield* runTool(root, "oxlint", [...LINT_FLAGS, ...files])

  const { diagnostics } = yield* decodeLintOutput(stdout).pipe(
    Effect.mapError(() => FenceError.make({ reason: `oxlint did not print JSON: ${output.slice(0, 600)}` })),
  )

  if (exitCode === 0) return yield* FenceError.make({ reason: "oxlint exited 0 on the planted files" })

  return diagnostics.map(({ code = "", filename = "" }): Finding => [filename.replaceAll("\\", "/"), ruleName(code)])
})

const typeFindings = Effect.fn("fence.typeFindings")(function* (root: string) {
  const { exitCode, stdout } = yield* runTool(root, "tsrs", ["--noEmit", "--pretty", "false"])

  if (exitCode === 0) return yield* FenceError.make({ reason: "tsrs exited 0 on the planted files" })

  // One diagnostic is a `file(line,column): error TS…` line, with more lines of text under it.
  return stdout.split(/\n(?=\S.*\(\d+,\d+\): error TS)/).flatMap((entry): ReadonlyArray<Finding> => {
    const [, file, code] = entry.match(/^(.+?)\(\d+,\d+\): error (TS\d+): /) ?? []
    const diagnostic = entry.match(/\beffect\((\w+)\)/)?.[1]

    return file === undefined || code === undefined
      ? []
      : [[file, diagnostic === undefined ? code : `effect/${diagnostic}`]]
  })
})

const formatFindings = Effect.fn("fence.formatFindings")(function* (root: string, files: ReadonlyArray<string>) {
  const { stdout } = yield* runTool(root, "oxfmt", ["--list-different", ...files])

  return stdout
    .split("\n")
    .map((file) => file.trim())
    .filter((file) => file !== "")
    .map((file): Finding => [file, "oxfmt"])
})

const modelFindings = Effect.fn("fence.modelFindings")(function* (root: string, files: ReadonlyArray<string>) {
  const results = yield* Effect.forEach(
    files,
    (file) => Effect.map(runTool(root, "tla", [file, "-noTE"]), (result) => ({ file, ...result })),
    { concurrency: 2 },
  )

  const broken = results.find(({ exitCode }) => exitCode !== 0 && exitCode !== TLA_INVARIANT_VIOLATED)

  if (broken !== undefined) {
    return yield* FenceError.make({
      reason: `tla exited ${broken.exitCode} on ${broken.file}: ${broken.output.slice(0, 600)}`,
    })
  }

  return results.filter(({ exitCode }) => exitCode !== 0).map(({ file }): Finding => [file, "tla"])
})

/** Runs the planted tests together with the workspace test, which names every test file that no project runs. */
const testFindings = Effect.fn("fence.testFindings")(function* (
  root: string,
  probe: string,
  files: ReadonlyArray<string>,
) {
  if (files.length === 0) return []

  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const report = path.join(root, probe, "vitest.json")

  const { output } = yield* runTool(root, "vitest", [
    "run",
    "--reporter=json",
    `--outputFile=${report}`,
    ...files,
    WORKSPACE_TEST,
  ])

  const { testResults } = yield* fs.readFileString(report).pipe(
    Effect.flatMap(decodeTestOutput),
    Effect.mapError(() => FenceError.make({ reason: `vitest wrote no JSON report: ${output.slice(0, 600)}` })),
  )

  const results = testResults.map(({ assertionResults, name }) => ({
    failed: assertionResults.filter(({ status }) => status === "failed"),
    file: name.replaceAll("\\", "/"),
    ran: assertionResults.length > 0,
  }))

  const workspace = results.find(({ file }) => file.endsWith(`/${WORKSPACE_TEST}`))

  if (workspace?.ran !== true) return yield* FenceError.make({ reason: `vitest did not run ${WORKSPACE_TEST}` })

  const messages = workspace.failed.flatMap(({ failureMessages }) => failureMessages).join("\n")

  return files.flatMap((file): ReadonlyArray<Finding> => {
    const result = results.find((item) => item.file.endsWith(`/${file}`))

    if (messages.includes(file)) return [[file, "vitest/uncollected"]]

    return result?.ran === true
      ? result.failed.map((): Finding => [file, "vitest"])
      : [[file, "vitest did not run this file"]]
  })
})

const compare = (file: PlantedFile, found: ReadonlyArray<string>): ReadonlyArray<string> => {
  const reported = found.length === 0 ? "nothing" : [...new Set(found)].toSorted().join(", ")
  const where = `${file.fixture} (${file.path})`

  const missed = file.expect.flatMap(({ count, name }) => {
    const matched = found.filter((item) => item === name).length

    return (count === undefined ? matched > 0 : matched === count)
      ? []
      : [`${where}: expected ${name}${count === undefined ? "" : ` x${count}`}, got ${matched}. Reported: ${reported}.`]
  })

  const refused = file.accept
    .filter((name) => (name === EVERYTHING ? found.length > 0 : found.includes(name)))
    .map((name) => `${where}: must accept ${name}. Reported: ${reported}.`)

  return [...missed, ...refused]
}

/** Plants every file, and removes it with any directory the planting created. */
const plant = Effect.fn("fence.plant")(function* (root: string, files: ReadonlyArray<PlantedFile>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  for (const file of files) {
    const target = path.join(root, file.path)

    if (file.path === "" || path.relative(root, target).startsWith("..") || (yield* fs.exists(target))) {
      return yield* FenceError.make({ reason: `${file.fixture}: cannot plant "${file.path}". Put {probe} in the path.` })
    }

    let created = target

    while (!(yield* fs.exists(path.dirname(created)))) created = path.dirname(created)

    yield* Effect.addFinalizer(() => fs.remove(created, { force: true, recursive: true }).pipe(Effect.orDie))
    yield* fs.makeDirectory(path.dirname(target), { recursive: true })
    yield* fs.writeFileString(target, file.body)
  }
})

const names = (files: ReadonlyArray<PlantedFile>, key: "accept" | "expect"): ReadonlySet<string> =>
  new Set(files.flatMap((file) => (key === "accept" ? file.accept : file.expect.map(({ name }) => name))))

/** Rules that no fixture proves. */
const uncovered = (
  referenceFiles: ReadonlyArray<PlantedFile>,
  projectFiles: ReadonlyArray<PlantedFile>,
): ReadonlyArray<string> => {
  const expected = names(referenceFiles, "expect")
  const accepted = names(referenceFiles, "accept")
  const local = names(projectFiles, "expect").union(names(projectFiles, "accept"))
  const localEntries = (projectConfig.overrides ?? []).slice(reference.overrides.length)
  const localRules = new Set(localEntries.flatMap((entry) => Object.keys(entry.rules ?? {})))

  return [
    ...Object.keys(reference.rules)
      .filter((rule) => rule.startsWith("effectrc/") && !(expected.has(rule) && accepted.has(rule)))
      .map((rule) => `${rule} needs an "expect" and an "accept" in tools/gate/fixtures/.`),
    ...[...localRules]
      .filter((rule) => !local.has(rule))
      .map((rule) => `${rule} has a local entry in oxlint.config.ts and no fixture in tools/fence/.`),
  ]
}

const fence = Effect.gen(function* () {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const root = path.resolve(import.meta.dirname, "../..")
  const probe = path.basename(yield* fs.makeTempDirectoryScoped({ directory: root, prefix: "__fence_" }))
  const hasVitest = "vitest" in manifest.devDependencies

  const referenceFiles = (yield* readFixtures(path.join(import.meta.dirname, "fixtures"), probe)).filter(
    ({ fixture }) => hasVitest || fixture !== TEST_RUNNER_FIXTURE,
  )

  const projectFiles = yield* readFixtures(path.join(root, "tools/fence"), probe)
  const planted = [...referenceFiles, ...projectFiles]

  yield* plant(root, planted)

  const code = planted.map((file) => file.path).filter((file) => /\.[cm]?tsx?$/.test(file))
  const models = code.filter((file) => file.endsWith(".tla.ts"))

  const tests = referenceFiles.filter(({ fixture }) => fixture === TEST_RUNNER_FIXTURE).map((file) => file.path)

  const findings = yield* Effect.all(
    [
      lintFindings(root, code),
      typeFindings(root),
      formatFindings(root, code),
      modelFindings(root, models),
      testFindings(root, probe, tests),
    ],
    { concurrency: 5 },
  )

  const byFile = Map.groupBy(findings.flat(), ([file]) => file)

  const failures = [
    ...planted.flatMap((file) => compare(file, (byFile.get(file.path) ?? []).map(([, name]) => name))),
    ...uncovered(referenceFiles, projectFiles),
  ]

  if (failures.length > 0) {
    return yield* FenceError.make({ reason: `${failures.length} problem(s)\n  - ${failures.join("\n  - ")}` })
  }

  const proved = names(planted, "expect").size

  return yield* Console.log(
    `fence passed: ${planted.length} planted files, ${proved} rules and diagnostics proved (${projectFiles.length} files are this project's own).`,
  )
})

fence.pipe(
  Effect.scoped,
  Effect.tapError((error) =>
    Console.error(`fence failed: ${error._tag === "FenceError" ? error.reason : String(error)}`),
  ),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain({ disableErrorReporting: true }),
)
