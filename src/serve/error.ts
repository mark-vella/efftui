import * as Schema from "effect/Schema"

export class SessionNotPublished extends Schema.TaggedError<SessionNotPublished, { readonly brand: unique symbol }>()(
  "Serve.SessionNotPublished",
  {
    port: Schema.Int,
    log: Schema.String,
  },
) {
  override get message() {
    return `efftui serve could not publish or read back the session record for port ${this.port}. Check ${this.log} for startup details before trying again`
  }
}

export class IncumbentUnresponsive extends Schema.TaggedError<
  IncumbentUnresponsive,
  { readonly brand: unique symbol }
>()("Serve.IncumbentUnresponsive", {
  port: Schema.Int,
  holderPid: Schema.Int,
  holderApiUrl: Schema.String,
}) {
  override get message() {
    return `efftui serve could not start on port ${this.port}: the recorded process ${this.holderPid} did not answer as that session at ${this.holderApiUrl}. Run efftui session status --port ${this.port} and inspect process ${this.holderPid} before deciding whether to stop it`
  }
}

export class StopFailed extends Schema.TaggedError<StopFailed, { readonly brand: unique symbol }>()(
  "Serve.StopFailed",
  {
    kind: Schema.Literals(["NoStateDirectory", "EncodeFailed", "WriteFailed"]),
    reason: Schema.String,
  },
) {
  override get message() {
    return `efftui serve could not export its spans on stop: ${this.reason}. Earlier exports are unchanged. Check $XDG_STATE_HOME/efftui/exports (default ~/.local/state/efftui/exports) for retained data`
  }
}
