import * as Effect from "effect/Effect"
import * as Path from "effect/Path"

import type { Version } from "./model.ts"
import { platformPackageName } from "./targets.ts"
import type { Target } from "./targets.ts"

export type Layout = {
  readonly root: string
  readonly packageJson: string
  readonly license: string
  readonly readme: string
  readonly skills: string
  readonly bunLicenses: string
  readonly noticeTexts: string
  readonly entry: string
  readonly launcherSource: string
  readonly binaryDirectory: (target: Target) => string
  readonly binary: (target: Target) => string
  readonly metafile: (target: Target) => string
  readonly platformDirectory: (target: Target) => string
  readonly launcherDirectory: string
  readonly launcherMetafile: string
  readonly artifacts: string
  readonly platformTarball: (target: Target, version: Version) => string
  readonly launcherTarball: (version: Version) => string
  readonly archive: (target: Target) => string
  readonly checksums: string
}

/** The file `npm pack` writes for `name` at `version`. */
export const tarballName = (name: string, version: Version) =>
  `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`

export const archiveName = (target: Target) => `efftui-${target.id}.tar.gz`

export const layoutOf = Effect.fnUntraced(function* (root: string) {
  const path = yield* Path.Path
  const dist = path.join(root, "dist", "release")
  const artifacts = path.join(dist, "artifacts")

  const layout: Layout = {
    root,
    packageJson: path.join(root, "package.json"),
    license: path.join(root, "LICENSE"),
    readme: path.join(root, "README.md"),
    skills: path.join(root, "skills"),
    bunLicenses: path.join(root, "licenses", "bun"),
    noticeTexts: path.join(root, "src", "release", "notices", "texts"),
    entry: path.join(root, "src", "index.tsx"),
    launcherSource: path.join(root, "src", "release", "launcher", "efftui.ts"),
    binaryDirectory: (target) => path.join(dist, target.id),
    binary: (target) => path.join(dist, target.id, "efftui"),
    metafile: (target) => path.join(dist, target.id, "metafile.json"),
    platformDirectory: (target) => path.join(dist, "npm", `efftui-${target.id}`),
    launcherDirectory: path.join(dist, "npm", "efftui"),
    launcherMetafile: path.join(dist, "launcher-metafile.json"),
    artifacts,
    platformTarball: (target, version) => path.join(artifacts, tarballName(platformPackageName(target), version)),
    launcherTarball: (version) => path.join(artifacts, tarballName("@markvella/efftui", version)),
    archive: (target) => path.join(artifacts, archiveName(target)),
    checksums: path.join(artifacts, "SHA256SUMS"),
  }

  return layout
})
