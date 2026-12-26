import type * as Cloudflare from "@alchemy.run/cloudflare"

export const GITHUB_CONFIG = {
  owner: "mark-vella",
  repository: "efftui",
  stackName: "EfftuiGitHub",
  ciTokenName: "efftui-ci",
  demoRetentionSeconds: 60 * 60 * 24 * 30,
  bucketJurisdiction: "default" satisfies Cloudflare.R2.Bucket.Jurisdiction,
  ciPermissionGroups: [
    "Account Settings Read",
    "Secrets Store Write",
    "Workers R2 Storage Write",
    "Workers Scripts Write",
  ] satisfies Array<Cloudflare.ApiToken.PermissionGroupRef>,
} as const
