#!/usr/bin/env node
import { spawn } from "node:child_process"
import { createRequire } from "node:module"
import { constants } from "node:os"
import { dirname, join } from "node:path"

const fail = (lines: ReadonlyArray<string>): never => {
  process.stderr.write(`${lines.join("\n")}\n`)

  return process.exit(1)
}

const require = createRequire(import.meta.url)

const readManifest = (manifest: unknown) =>
  typeof manifest === "object" &&
  manifest !== null &&
  "name" in manifest &&
  typeof manifest.name === "string" &&
  "optionalDependencies" in manifest &&
  typeof manifest.optionalDependencies === "object" &&
  manifest.optionalDependencies !== null
    ? { name: manifest.name, packages: Object.keys(manifest.optionalDependencies) }
    : fail([
        "efftui could not read its package.json, which needs a name and optionalDependencies.",
        "Reinstall efftui.",
      ])

const manifest = readManifest(require("../package.json"))

const key = `${process.platform}-${process.arch}`

const platformPackage = `${manifest.name}-${key}`

const supported = manifest.packages.map((name) => name.slice(manifest.name.length + 1))

if (!supported.includes(key)) {
  fail([`efftui does not run on ${key}.`, `Supported platforms: ${supported.join(", ")}.`])
}

const resolvePlatformPackage = () => {
  try {
    return dirname(require.resolve(`${platformPackage}/package.json`))
  } catch {
    return undefined
  }
}

const isMuslLinux = () => {
  if (process.platform !== "linux") {
    return false
  }

  const report = process.report.getReport()
  const header: unknown = "header" in report ? report.header : undefined

  return typeof header === "object" && header !== null && !("glibcVersionRuntime" in header)
}

const platformDirectory = resolvePlatformPackage()

if (platformDirectory === undefined) {
  fail(
    isMuslLinux()
      ? [
          "efftui does not run on musl Linux. Its Linux builds need glibc.",
          `Supported platforms: ${supported.join(", ")}.`,
        ]
      : [
          `efftui could not find ${platformPackage}, which holds the efftui binary for ${key}.`,
          `Reinstall ${manifest.name} without --omit=optional (or --no-optional) so npm installs it.`,
        ],
  )
} else {
  const binary = join(platformDirectory, "bin", "efftui")
  const child = spawn(binary, process.argv.slice(2), { stdio: "inherit" })

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => child.kill(signal))
  }

  child.on("error", (error) =>
    fail([
      `efftui could not start ${binary}: ${error.message}`,
      `Check that the binary exists and is executable. Reinstall ${manifest.name} if the installation is incomplete.`,
    ]),
  )

  child.on("exit", (code, signal) => {
    process.exit(code ?? 128 + (signal === null ? 0 : constants.signals[signal]))
  })
}
