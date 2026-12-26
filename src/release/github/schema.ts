import * as Schema from "effect/Schema"

export const ReleaseId = Schema.Int.pipe(Schema.brand("GitHubReleaseId"))

export type ReleaseId = typeof ReleaseId.Type

export const AssetId = Schema.Int.pipe(Schema.brand("GitHubAssetId"))

export type AssetId = typeof AssetId.Type

export const Sha256 = Schema.String.pipe(Schema.check(Schema.isPattern(/^[0-9a-f]{64}$/)), Schema.brand("Sha256"))

export type Sha256 = typeof Sha256.Type
