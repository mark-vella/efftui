import * as Array from "effect/Array"
import * as Schema from "effect/Schema"

import { Sha256 } from "@efftui/release/github/schema.ts"
import { targets } from "@efftui/release/targets.ts"

export const Commit = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/))

export type TargetId = typeof TargetId.Type

export const TargetId = Schema.Literals(Array.map(targets, (target) => target.id))

export type ComponentKind = typeof ComponentKind.Type

export const ComponentKind = Schema.Literals(["dependency", "port", "crate", "npm", "icu", "bun", "webkit", "rust"])

export type LicenseFile = typeof LicenseFile.Type

export const LicenseFile = Schema.Struct({ path: Schema.String, sha256: Sha256 })

export type Component = typeof Component.Type

export const Component = Schema.Struct({
  name: Schema.String,
  kind: ComponentKind,
  version: Schema.String,
  source: Schema.String,
  license: Schema.String,
  targets: Schema.Array(TargetId),
  files: Schema.Array(LicenseFile),
  note: Schema.String.pipe(Schema.optionalKey),
})

export type ThirdParty = typeof ThirdParty.Type

export const ThirdParty = Schema.Struct({
  bun: Schema.Struct({ version: Schema.String, commit: Commit }),
  components: Schema.Array(Component),
})

/** `licenses/bun/third-party.json`, without its final newline. */
export const ThirdPartyJson = Schema.fromJsonString(ThirdParty, { space: 2 })

export type CopyleftFamily = typeof CopyleftFamily.Type

export const CopyleftFamily = Schema.Literals([
  "GPL",
  "LGPL",
  "AGPL",
  "MPL",
  "Artistic",
  "EPL",
  "CDDL",
  "CPL",
  "CPAL",
  "APSL",
  "OSL",
  "RPL",
  "RPSL",
  "SSPL",
  "EUPL",
  "MS-RL",
  "NPL",
  "QPL",
  "Sleepycat",
  "Watcom",
  "CeCILL",
  "BUSL",
  "ErlPL",
  "IPL",
  "SPL",
  "CAL",
  "Parity",
  "BSD-Protection",
  "copyleft-next",
])

export type ExclusionReason = typeof ExclusionReason.Type

/**
 * Why a copyleft match needs no component: the file is not compiled for any shipped target, is only a build or test
 * file, elects another licence of a multi-licence file, is the licence text of a covered component, or names that
 * licence only in passing.
 */
export const ExclusionReason = Schema.Literals([
  "not-compiled",
  "build-or-test",
  "elected-alternative",
  "licence-text",
  "mention",
])

export type Classification = typeof Classification.Type

export const Classification = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("component"), component: Schema.NonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("excluded"), reason: ExclusionReason, detail: Schema.NonEmptyString }),
])

export type CopyleftHit = typeof CopyleftHit.Type

/** A file that names a copyleft licence, with the versions of it the file states, when it states any. */
export const CopyleftHit = Schema.Struct({
  path: Schema.String,
  family: CopyleftFamily,
  versions: Schema.String.pipe(Schema.NonEmptyArray, Schema.optionalKey),
})

export type LicenceIdentifier = typeof LicenceIdentifier.Type

/** An SPDX identifier the scan met, as the permissive allowlist, the exception allowlist or a copyleft family has it. */
export const LicenceIdentifier = Schema.Union([
  Schema.Struct({ id: Schema.String, kind: Schema.Literals(["permissive", "exception"]) }),
  Schema.Struct({ id: Schema.String, kind: Schema.Literal("copyleft"), family: CopyleftFamily }),
])

export type CopyleftTree = typeof CopyleftTree.Type

export const CopyleftTree = Schema.Struct({
  tree: Schema.String,
  source: Schema.String,
  paths: Schema.Array(Schema.String),
  hits: Schema.Array(Schema.Struct({ ...CopyleftHit.fields, classification: Classification })),
})

export type CopyleftScan = typeof CopyleftScan.Type

export const CopyleftScan = Schema.Struct({
  bun: Schema.Struct({ version: Schema.String, commit: Commit }),
  pattern: Schema.String,
  identifiers: Schema.Array(LicenceIdentifier),
  trees: Schema.Array(CopyleftTree),
})

/** `licenses/bun/copyleft-scan.json`, without its final newline. */
export const CopyleftScanJson = Schema.fromJsonString(CopyleftScan, { space: 2 })

const Source = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("git"), repository: Schema.String, commit: Commit }),
  Schema.Struct({ kind: Schema.Literal("archive"), url: Schema.String, sha256: Sha256 }),
  Schema.Struct({ kind: Schema.Literal("crate"), name: Schema.String, version: Schema.String, sha256: Sha256 }),
])

/** The part of `licenses/bun/sources.json` the third-party inventory reads: the pins and the shipped copyleft texts. */
export type BunSources = typeof BunSourcesJson.Type

export const BunSourcesJson = Schema.fromJsonString(
  Schema.Struct({
    bun: Schema.Struct({ version: Schema.String, commit: Commit, repository: Schema.String }),
    components: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        licenses: Schema.Array(Schema.String),
        source: Source,
        texts: Schema.Array(Schema.String),
      }),
    ),
    buildSources: Schema.Array(Schema.Struct({ name: Schema.String, source: Source })),
    texts: Schema.Array(Schema.Struct({ path: Schema.String, sha256: Sha256 })),
  }),
)
