import * as Array from "effect/Array"
import * as Option from "effect/Option"

export const targets = [
  { id: "darwin-arm64", os: "darwin", cpu: "arm64", bunTarget: "bun-darwin-arm64", libc: Option.none<"glibc">() },
  { id: "linux-arm64", os: "linux", cpu: "arm64", bunTarget: "bun-linux-arm64", libc: Option.some("glibc" as const) },
  {
    id: "linux-x64",
    os: "linux",
    cpu: "x64",
    bunTarget: "bun-linux-x64-baseline",
    libc: Option.some("glibc" as const),
  },
] as const

export type Target = (typeof targets)[number]

/** The target built for `platform` and `arch` (Node's `process.platform` and `process.arch`), if efftui ships one. */
export const hostTarget = (host: { readonly platform: string; readonly arch: string }): Option.Option<Target> =>
  Array.findFirst(targets, (target) => target.os === host.platform && target.cpu === host.arch)

export const platformPackageName = (target: Target) => `@markvella/efftui-${target.id}` as const
