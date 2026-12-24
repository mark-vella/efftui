#!/usr/bin/env node
/**
 * Runs every gate, reports all of them, and fails when one failed.
 *
 *   node tools/gate/run.ts check   typecheck, lint, format. Seconds.
 *   node tools/gate/run.ts gate    check, tests, models, the project's own `gate:*` scripts, then the fence.
 *
 * Every step is a `package.json` script. A step runs when it applies:
 *   test      when the script exists.
 *   verify    when the project has a `*.tla.ts` model. `tla` exits 1 without one.
 *   gate:*    every script with that prefix. A project adds a gate this way, and edits no reference script.
 */

import { spawnSync } from "node:child_process"
import { globSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

const ROOT = resolve(import.meta.dirname, "../..")
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))
const scripts: ReadonlyArray<string> = Object.keys(manifest.scripts ?? {})
const manager = String(manifest.packageManager ?? "pnpm").replace(/@.*$/, "")

const hasModel = (): boolean =>
  globSync("**/*.tla.ts", {
    cwd: ROOT,
    exclude: (entry) => /(?:^|[\\/])(?:node_modules|repos|tools|\.git)$/.test(typeof entry === "string" ? entry : entry.name),
  }).length > 0

const check = ["typecheck", "lint", "fmt:check"]

const steps = {
  check,
  gate: [
    ...check,
    ...(scripts.includes("test") ? ["test"] : []),
    ...(hasModel() ? ["verify"] : []),
    ...scripts.filter((name) => name.startsWith("gate:")),
    // Last, because it plants files that the other steps would read.
    "fence",
  ],
}

const mode = process.argv[2] === "check" ? "check" : "gate"

const results = steps[mode].map((step) => {
  const started = Date.now()
  const { status } = spawnSync(manager, ["run", step], {
    cwd: ROOT,
    shell: process.platform === "win32",
    stdio: "inherit",
  })

  return { passed: status === 0, seconds: ((Date.now() - started) / 1000).toFixed(1), step }
})

const failed = results.filter(({ passed }) => !passed)

const lines = results.map(({ passed, seconds, step }) => `  ${passed ? "pass" : "FAIL"}  ${step} (${seconds} s)`)

process.stdout.write(`\n${mode}\n${lines.join("\n")}\n`)

if (failed.length > 0) {
  process.stdout.write(`${failed.length} of ${results.length} failed: ${failed.map(({ step }) => step).join(", ")}\n`)
  process.exitCode = 1
}
