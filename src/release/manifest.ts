import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

import type { RootPackage } from "./model.ts"
import { platformPackageName, targets } from "./targets.ts"
import type { Target } from "./targets.ts"

const encodeManifest = Schema.encodeEffect(Schema.fromJsonString(Schema.JsonObject, { space: 2 }))

/** The package.json of `target`'s binary package: no `bin`, installable only where `target` runs. */
export const platformManifest = (input: { readonly pkg: RootPackage; readonly target: Target }) => {
  const { pkg, target } = input

  const head = {
    name: platformPackageName(target),
    version: pkg.version,
    description: `efftui binary for ${target.id}. Install ${pkg.name} instead.`,
    license: pkg.license,
    repository: pkg.repository,
    os: [target.os],
    cpu: [target.cpu],
  }

  const tail = { files: ["bin", "LICENSE", "THIRD-PARTY-NOTICES.txt", "licenses"], publishConfig: { access: "public" } }

  return Option.match(target.libc, {
    onNone: () => ({ ...head, ...tail }),
    onSome: (libc) => ({ ...head, libc: [libc], ...tail }),
  })
}

/** The package.json of the package users install: a Node launcher that runs the matching platform package. */
export const launcherManifest = (pkg: RootPackage) => ({
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  license: pkg.license,
  repository: pkg.repository,
  homepage: pkg.homepage,
  bugs: pkg.bugs,
  type: "module",
  bin: { efftui: "bin/efftui.js" },
  files: ["bin", "skills", "README.md", "LICENSE"],
  engines: { node: ">=18" },
  optionalDependencies: Record.fromEntries(Array.map(targets, (target) => [platformPackageName(target), pkg.version])),
  publishConfig: { access: "public" },
})

/** The text of the package.json file that holds `manifest`. */
export const manifestJson = (manifest: ReturnType<typeof platformManifest> | ReturnType<typeof launcherManifest>) =>
  encodeManifest(manifest).pipe(
    Effect.map((json) => `${json}\n`),
    Effect.orDie,
  )
