import * as Array from "effect/Array"
import * as Schema from "effect/Schema"

export class ChecksumMismatch extends Schema.TaggedError<ChecksumMismatch, { readonly brand: unique symbol }>()(
  "BunThirdParty.ChecksumMismatch",
  {
    source: Schema.String,
    expected: Schema.String,
    actual: Schema.String,
  },
) {
  override get message() {
    return `Checksum mismatch for ${this.source}: expected ${this.expected}, got ${this.actual}`
  }
}

export class DownloadFailed extends Schema.TaggedError<DownloadFailed, { readonly brand: unique symbol }>()(
  "BunThirdParty.DownloadFailed",
  {
    source: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `Download failed for ${this.source}`
  }
}

export class UnclassifiedDependency extends Schema.TaggedError<
  UnclassifiedDependency,
  { readonly brand: unique symbol }
>()("BunThirdParty.UnclassifiedDependency", { dependency: Schema.String, kind: Schema.String }) {
  override get message() {
    return `Bun's build enables ${this.kind} ${this.dependency}, which has no license classification; add it to the generator after reading its license`
  }
}

export class UnclassifiedCopyleft extends Schema.TaggedError<UnclassifiedCopyleft, { readonly brand: unique symbol }>()(
  "BunThirdParty.UnclassifiedCopyleft",
  { hits: Schema.Array(Schema.String) },
) {
  override get message() {
    return `Copyleft matches without exactly one rule in copyleft.ts; read each file's licence and classify it:\n${Array.join(this.hits, "\n")}`
  }
}

export class UnknownLicence extends Schema.TaggedError<UnknownLicence, { readonly brand: unique symbol }>()(
  "BunThirdParty.UnknownLicence",
  {
    identifiers: Schema.Array(Schema.String),
  },
) {
  override get message() {
    return `SPDX identifiers in neither the permissive allowlist in licences.ts nor a copyleft family in copyleft.ts, or quoted licence statements that are not wholly an SPDX expression; read each licence and add it to one of them:\n${Array.join(this.identifiers, "\n")}`
  }
}

export class LicenseTextMissing extends Schema.TaggedError<LicenseTextMissing, { readonly brand: unique symbol }>()(
  "BunThirdParty.LicenseTextMissing",
  {
    component: Schema.String,
    detail: Schema.String,
  },
) {
  override get message() {
    return `No license text for ${this.component}: ${this.detail}`
  }
}

export class UnreadableInput extends Schema.TaggedError<UnreadableInput, { readonly brand: unique symbol }>()(
  "BunThirdParty.UnreadableInput",
  {
    input: Schema.String,
    detail: Schema.String.pipe(Schema.optionalKey),
    cause: Schema.Defect().pipe(Schema.optionalKey),
  },
) {
  override get message() {
    return this.detail === undefined ? `Cannot read ${this.input}` : `Cannot read ${this.input}: ${this.detail}`
  }
}

export class AmbiguousSource extends Schema.TaggedError<AmbiguousSource, { readonly brand: unique symbol }>()(
  "BunThirdParty.AmbiguousSource",
  {
    dependencyOrRepository: Schema.String,
    sources: Schema.Array(Schema.String),
  },
) {
  override get message() {
    return `Bun's build gives ${this.dependencyOrRepository} more than one source, which the generator's one checkout per repository and one notice directory per dependency cannot hold:\n${Array.join(this.sources, "\n")}`
  }
}
