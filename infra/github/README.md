# `infra/github`

Out-of-band Alchemy v2 stack that bootstraps repository CI infrastructure:

- Mints a least-privilege Cloudflare account API token (`Cloudflare.ApiToken.AccountApiToken`).
- Provisions a public Cloudflare R2 bucket (`Demos`) with 30-day `pr-*` object expiry.
- Syncs `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `DEMO_BUCKET`, and `DEMO_BASE_URL` to GitHub Actions (all protected with `RemovalPolicy.retain()`).

## First-Time Setup

1. Edit `src/config.ts` with your GitHub `owner`, `repository`, `stackName`, `ciTokenName`, and optional `bucketJurisdiction` (for example `"eu"`).
2. Configure Alchemy credentials locally (uses `gh auth token` or a stored PAT for GitHub, and a Cloudflare API token with `Account API Tokens: Write` + `R2: Write`):

   ```sh
   bun run --cwd infra/github alchemy profile edit --add Cloudflare --add GitHub
   ```

3. Bootstrap the Cloudflare remote state store once per Cloudflare account (auto-creates the Alchemy state Worker, SQLite Durable Object, and Secrets Store — no manual bucket needed):

   ```sh
   bun run infra:state:bootstrap
   ```

4. Preview and apply the stack (passing `CLOUDFLARE_ACCOUNT_ID` prevents deploying against the wrong Cloudflare account):

   ```sh
   CLOUDFLARE_ACCOUNT_ID=<your-account-id> bun run infra:github:plan
   CLOUDFLARE_ACCOUNT_ID=<your-account-id> bun run infra:github:deploy
   ```

## Layout & Scaling

This directory follows the one-package-per-stack layout (`infra/*` in `package.json#workspaces`):

- `alchemy.run.ts` — thin composition root (default entrypoint; no `--config` flag required).
- `src/config.ts` — repository constants and permission groups.
- `src/state.ts` — state store layer (`Alchemy.localState()` in dev, `Cloudflare.state()` otherwise; hook for `AWS.stateEncryption` later).
- `src/ci-token.ts` — scoped Cloudflare CI token.
- `src/bucket.ts` — R2 demos/artifacts bucket and lifecycle rules.
- `src/secrets.ts` — GitHub Actions secrets and variables.

Add additional isolated stacks beside this one under `infra/<stack>/` (for example `infra/state-key/` for AWS KMS state encryption or `infra/app/` for runtime services).

## Rules for `infra/`

- Pin `alchemy`, `@alchemy.run/*` and `@cloudflare/workers-types` in `infra/*/package.json` through `catalog:development`, never in the root `package.json`. Reason: their types would reach application code.
- Never commit `.alchemy/`. It holds local state, and the reference config already ignores it.
- `Cloudflare.state()` is one store for the whole Cloudflare account. An Alchemy upgrade here can change the store that your other repositories use. Before you upgrade, check which repositories share it.
- This bucket is public. Do not put user data or private builds in it.
