#!/usr/bin/env node
/**
 * Refuses the edits that make the gate pass without fixing code. Runs on Node alone, before any tool does.
 *
 *   node tools/gate/guard.ts                 Checks only.
 *   node tools/gate/guard.ts -- oxlint ...   Checks, then runs the command. Fails when either fails.
 *
 * It compares the working tree with a base commit: `GATE_BASE`, or `HEAD^1` in CI (the target branch of a pull
 * request, or the previous commit of a push), or the merge base with the default branch.
 *
 * What it refuses:
 *   1. `oxlint-suppressions.json` in a project that did not have one, and a count in it that grew.
 *   2. A changed file in `tools/gate/` or `tools/oxlint/`. An update changes them, and moves the commit in
 *      `tools/effectrc.md` in the same change.
 *   3. A reference script in `package.json` that changed, or that no longer runs the file in `tools/gate/` it is for.
 *   4. A compiler flag or an Effect diagnostic in `tsconfig.json` that was lowered.
 *   5. An entry in `oxlint.config.ts` or `tsconfig.json` that turns a rule off, or ignores code, for every package.
 *
 * It is a tripwire. A change can edit this file too. The lock is a required review of these paths.
 */

import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join, matchesGlob, resolve } from "node:path"

const ROOT = resolve(import.meta.dirname, "../..")
const RECORD = "tools/effectrc.md"
const SUPPRESSIONS = "oxlint-suppressions.json"
const REFERENCE_DIRECTORIES = ["tools/gate", "tools/oxlint"]
const REFERENCE_SCRIPTS = ["typecheck", "lint", "fmt:check", "check", "fence", "gate"]
/** What each script must run. A merge during an update can leave the project's older script in place. */
const SCRIPT_RUNS = {
  check: "tools/gate/run.ts check",
  fence: "tools/gate/fence.ts",
  gate: "tools/gate/run.ts gate",
  lint: "tools/gate/guard.ts -- oxlint",
}
/** Flags a project owns. They change what the compiler can read, not how strict it is. */
const PROJECT_FLAGS = new Set(["paths", "types", "lib", "jsx", "jsxImportSource", "plugins"])
/** Files no real entry names, so a glob that matches one of them covers every package. */
const ANY_FILE = ["packages/zz-any/src/zz-any.ts", "apps/zz-any/src/zz-any.ts", "src/zz-any.ts"]

type Json = null | boolean | number | string | ReadonlyArray<Json> | { readonly [key: string]: Json }
type JsonObject = { readonly [key: string]: Json }

const failures: Array<string> = []

const git = (...args: ReadonlyArray<string>): string | undefined => {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })

  return result.status === 0 ? result.stdout.trimEnd() : undefined
}

const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const objectAt = (value: Json | undefined, ...keys: ReadonlyArray<string>): JsonObject => {
  let current = value

  for (const key of keys) current = isObject(current) ? current[key] : undefined

  return isObject(current) ? current : {}
}

const parse = (path: string, text: string | undefined): Json | undefined => {
  if (text === undefined) return undefined

  try {
    return JSON.parse(text)
  } catch {
    failures.push(`${path} is not plain JSON, so the guard cannot read it. Remove comments and trailing commas.`)

    return undefined
  }
}

const now = (path: string): string | undefined =>
  existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8").trimEnd() : undefined

/** The commit to compare with. `undefined` while the repository has no commit to compare with. */
const findBase = (): string | undefined => {
  if (process.env["GATE_BASE"]) return process.env["GATE_BASE"]

  const parent = git("rev-parse", "--verify", "--quiet", "HEAD^1")

  if (process.env["CI"]) {
    if (parent === undefined && git("rev-parse", "--is-shallow-repository") === "true") {
      failures.push("CI fetched one commit, so there is nothing to compare with. Check out with `fetch-depth: 2`.")
    }

    return parent
  }

  for (const branch of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) {
    const common = git("merge-base", "HEAD", branch)

    if (common !== undefined) return common
  }

  return git("rev-parse", "--verify", "--quiet", "HEAD")
}

const before = (base: string | undefined, path: string): string | undefined =>
  base === undefined ? undefined : git("show", `${base}:${path}`)

const isUnscoped = (globs: ReadonlyArray<string>): string | undefined =>
  globs.find((glob) => {
    const pattern = glob.replace(/^\.?\//, "")

    return ANY_FILE.some((file) => matchesGlob(file, pattern) || file.startsWith(`${pattern.replace(/\/$/, "")}/`))
  })

const strings = (value: Json | undefined): ReadonlyArray<string> =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []

const checkSuppressions = (base: string | undefined, isSetup: boolean, isUpdate: boolean): void => {
  const current = parse(SUPPRESSIONS, now(SUPPRESSIONS))

  if (!existsSync(join(ROOT, SUPPRESSIONS)) || isSetup) return

  const old = before(base, SUPPRESSIONS)

  if (old === undefined) {
    failures.push(`${SUPPRESSIONS} hides lint errors. Delete it and fix the code. Do not run --suppress-all.`)

    return
  }

  if (isUpdate) return

  const oldCounts = parse(SUPPRESSIONS, old)

  for (const [file, rules] of Object.entries(objectAt(current))) {
    for (const rule of Object.keys(objectAt(rules))) {
      const count = Number(objectAt(rules, rule)["count"] ?? 0)
      const oldCount = Number(objectAt(oldCounts, file, rule)["count"] ?? 0)

      if (count > oldCount) {
        failures.push(`${SUPPRESSIONS}: ${file} went from ${oldCount} to ${count} for ${rule}. Fix the new ones.`)
      }
    }
  }
}

const checkReferenceFiles = (base: string): void => {
  const changed = [
    git("diff", "--name-only", "--no-renames", base, "--", ...REFERENCE_DIRECTORIES),
    git("ls-files", "--others", "--exclude-standard", "--", ...REFERENCE_DIRECTORIES),
  ].flatMap((output) => (output ?? "").split("\n").filter((file) => file !== ""))

  for (const file of changed) {
    failures.push(`${file} is a reference file and changed without an update. Put project entries in oxlint.config.ts.`)
  }

  const scripts = objectAt(parse("package.json", now("package.json")), "scripts")
  const oldScripts = objectAt(parse("package.json", before(base, "package.json")), "scripts")

  for (const name of REFERENCE_SCRIPTS) {
    if (oldScripts[name] !== undefined && scripts[name] !== oldScripts[name]) {
      failures.push(`package.json: the reference script "${name}" changed. Add a "gate:<name>" script instead.`)
    }
  }
}

const checkScripts = (): void => {
  const scripts = objectAt(parse("package.json", now("package.json")), "scripts")

  for (const [name, command] of Object.entries(SCRIPT_RUNS)) {
    if (!String(scripts[name]).includes(command)) {
      failures.push(`package.json: the script "${name}" does not run "${command}". Copy it from the reference.`)
    }
  }
}

const effectPlugin = (config: Json | undefined): JsonObject => {
  const plugins = objectAt(config, "compilerOptions")["plugins"]
  const found = Array.isArray(plugins)
    ? plugins.find((plugin) => objectAt(plugin)["name"] === "@effect/language-service")
    : undefined

  return objectAt(found)
}

const checkCompiler = (base: string | undefined): void => {
  const config = parse("tsconfig.json", now("tsconfig.json"))
  const plugin = effectPlugin(config)
  const overrides = Array.isArray(plugin["overrides"]) ? plugin["overrides"] : []

  for (const entry of overrides) {
    const lowered = Object.entries(objectAt(entry, "options", "diagnosticSeverity")).filter(([, to]) => to !== "error")
    const glob = isUnscoped(strings(objectAt(entry)["include"]))

    if (glob !== undefined && lowered.length > 0) {
      failures.push(`tsconfig.json: the plugin override for "${glob}" covers every package. Name the files that need it.`)
    }
  }

  const excluded = isUnscoped(strings(objectAt(config)["exclude"]))

  if (excluded !== undefined) failures.push(`tsconfig.json: "exclude" has "${excluded}", which skips project code.`)
  if (base === undefined) return

  const oldConfig = parse("tsconfig.json", before(base, "tsconfig.json"))
  const flags = objectAt(config, "compilerOptions")

  for (const [flag, value] of Object.entries(objectAt(oldConfig, "compilerOptions"))) {
    if (!PROJECT_FLAGS.has(flag) && JSON.stringify(flags[flag]) !== JSON.stringify(value)) {
      failures.push(`tsconfig.json: "${flag}" changed from ${JSON.stringify(value)}. Fix the code instead.`)
    }
  }

  const severities = objectAt(plugin, "diagnosticSeverity")

  for (const [name, value] of Object.entries(objectAt(effectPlugin(oldConfig), "diagnosticSeverity"))) {
    if (value === "error" && severities[name] !== "error") {
      failures.push(`tsconfig.json: the diagnostic "${name}" is no longer "error". Fix the code instead.`)
    }
  }
}

const checkLintConfig = async (): Promise<void> => {
  const { reference } = await import("../oxlint/config.ts")
  const { default: config } = await import("../../oxlint.config.ts")
  const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right)
  const overrides = config.overrides ?? []
  const ignored = config.ignorePatterns ?? []

  const rest = ["rules", "categories", "options", "plugins", "env"] as const

  if (
    rest.some((key) => !same(config[key], reference[key])) ||
    !same(overrides.slice(0, reference.overrides.length), reference.overrides) ||
    !same(ignored.slice(0, reference.ignorePatterns.length), reference.ignorePatterns)
  ) {
    failures.push("oxlint.config.ts must be `withReference({ ignorePatterns, overrides })` and change nothing else.")
  }

  for (const entry of overrides.slice(reference.overrides.length)) {
    const glob = isUnscoped(entry.files)

    const lowered = Object.entries(entry.rules ?? {}).filter(([, setting]) =>
      ["off", "allow", "warn", 0, 1].some((level) => level === (Array.isArray(setting) ? setting[0] : setting)),
    )

    if (glob !== undefined && lowered.length > 0) {
      const rules = lowered.map(([rule]) => rule).join(", ")

      failures.push(`oxlint.config.ts: "${glob}" turns off ${rules} for every package. Name the files that need it.`)
    }
  }

  const hidden = isUnscoped(ignored.slice(reference.ignorePatterns.length))

  if (hidden !== undefined) failures.push(`oxlint.config.ts: "${hidden}" ignores project code.`)
}

const base = findBase()
const record = now(RECORD)
const oldRecord = before(base, RECORD)

if (record === undefined && oldRecord !== undefined) failures.push(`${RECORD} is gone. It names the reference commit.`)

/** The change that adds the reference. A project that is converted writes its first suppressions here. */
const isSetup = record !== undefined && oldRecord === undefined
const isUpdate = record !== undefined && oldRecord !== undefined && record !== oldRecord

checkSuppressions(base, isSetup, isUpdate)
checkScripts()
if (base !== undefined && oldRecord !== undefined && !isUpdate) checkReferenceFiles(base)
checkCompiler(oldRecord === undefined || isUpdate ? undefined : base)
await checkLintConfig()

for (const failure of failures) process.stderr.write(`guard: ${failure}\n`)

const separator = process.argv.indexOf("--")
const [command, ...args] = separator === -1 ? [] : process.argv.slice(separator + 1)

const status =
  command === undefined
    ? 0
    : (spawnSync(command, args, { cwd: ROOT, shell: process.platform === "win32", stdio: "inherit" }).status ?? 1)

process.exitCode = failures.length > 0 ? 1 : status
