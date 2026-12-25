import * as Schema from "effect/Schema"

import { Sha256 } from "./schema.ts"

export class RequestFailed extends Schema.TaggedError<RequestFailed, { readonly brand: unique symbol }>()(
  "GitHub.RequestFailed",
  {
    operation: Schema.Literals(["findRelease", "createRelease", "uploadAsset", "deleteAsset"]),
    status: Schema.Int.pipe(Schema.optional),
    cause: Schema.Defect(),
  },
) {
  override get message() {
    const status = this.status === undefined ? "" : ` with HTTP ${this.status}`

    const hint =
      this.status === 401 || this.status === 403
        ? ": check EFFTUI_GITHUB_TOKEN has Contents write on the repository"
        : ""

    const outcome = {
      findRelease: "Could not read the GitHub release",
      createRelease: "Could not confirm creation of the GitHub release",
      uploadAsset: "Could not confirm the GitHub release asset upload",
      deleteAsset: "Could not confirm removal of an unfinished GitHub release asset",
    }[this.operation]

    return `${outcome}${status}${hint}. Fix the reported cause, then rerun the same release github command with the same staged archives; existing releases and matching assets are reused.`
  }
}

export class AssetConflict extends Schema.TaggedError<AssetConflict, { readonly brand: unique symbol }>()(
  "GitHub.AssetConflict",
  {
    asset: Schema.String,
    local: Sha256,
    remote: Sha256.pipe(Schema.optional),
  },
) {
  override get message() {
    const issue = this.remote === undefined ? "its content could not be verified" : "its content differs"

    return `Release asset ${this.asset} was not replaced because ${issue} (local sha256:${this.local}, remote ${
      this.remote === undefined ? "no digest" : `sha256:${this.remote}`
    }). Ask the release owner to compare the local and published assets and decide which content to keep before continuing.`
  }
}
