import * as Schema from "effect/Schema"

export const DefaultServerHost = "127.0.0.1"

export const DefaultServerPort = 34_437

/** The poll intervals the Metrics pane steps through, in milliseconds. */
export const PollIntervalMillis = Schema.Literals([250, 500, 1000, 2000, 5000])

export const DefaultPollIntervalMillis: typeof PollIntervalMillis.Type = 500

export const DefaultAgentIdleTimeoutSeconds = 180
