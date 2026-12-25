import * as Context from "effect/Context"
import type * as Redacted from "effect/Redacted"

import type { InstanceId } from "./Api.ts"
import type { Pid } from "./record.ts"

/**
 * Who this session is and where its API listens. `port` is the DevTools port that keys the session; `apiUrl` is the
 * API on its own ephemeral loopback port; `cwd` is the canonical directory the session started in. `published` is the
 * original record acquisition result, independent of later changes to that file.
 */
export class SessionEndpoint extends Context.Service<
  SessionEndpoint,
  {
    readonly id: InstanceId
    readonly version: string
    readonly pid: Pid
    readonly cwd: string
    readonly port: number
    readonly apiUrl: string
    readonly devtoolsUrl: string
    readonly password: Redacted.Redacted
    readonly published: boolean
  }
>()("@markvella/efftui/server/SessionEndpoint") {}
