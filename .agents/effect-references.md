# Effect v4 Reference Repositories

When in doubt about real-world Effect v4 patterns, architecture, or idioms beyond `node_modules/effect/` and `repos/effect/`, check these curated Effect v4 repositories.

Adapt anything you borrow to this project's stricter `AGENTS.md`, TypeScript, Oxlint, and Traits rules (for example: namespace imports like `import * as Effect from "effect/Effect"`, branded `Schema.TaggedError`, and `.make(...)` constructors).

## Quick lookup by topic

| When you need a reference for… | Check |
| --- | --- |
| Large-scale application architecture | `pingdotgg/t3code`, `mattpocock/cookout`, `Makisuo/bark`, `joelhooks/rat-stack`, `dmmulroy/cf-twitch` |
| AI coding agents, harnesses & MCP | `Effectful-Tech/clanka`, `yielded-dev/agent`, `humanlayer/fold`, `tim-smart/chad`, `UsefulSoftwareCo/executor`, `jdegoes/shem`, `dmmulroy/pi-web-tools` |
| Distributed systems, sync & actors | `livestorejs/livestore`, `clavia-labs/tardigrade`, `dmmulroy/shaledb`, `dmmulroy/cf-workflow-pool`, `jdegoes/shem` |
| Durable execution, jobs & queues | `TeamWarp/effect-mq`, `yielded-dev/agent`, `clavia-labs/tardigrade`, `dmmulroy/cf-workflow-pool` |
| Infrastructure, Cloudflare & Alchemy | `alchemy-run/alchemy`, `alchemy-run/distilled`, `dmmulroy/cf-twitch`, `dmmulroy/shaledb`, `joelhooks/rat-stack` |
| Auth, SDKs & reusable layers | `yielded-dev/auth`, `dmmulroy/rex-sdk`, `alchemy-run/distilled`, `neolectron/slayers` |
| Observability, tracing & DevTools | `kitlangton/motel`, `neolectron/slayers`, `dmmulroy/pi-web-tools`, `livestorejs/livestore`, `pingdotgg/t3code` |
| Effect UI (`@effect/ui`) | `Makisuo/bark`, `neolectron/slayers` (`effect-debug`) |

## Curated repositories

| Repository | What to study |
| --- | --- |
| [pingdotgg/t3code](https://github.com/pingdotgg/t3code) | Large-scale coding agent app, orchestration, streaming, and server architecture |
| [UsefulSoftwareCo/executor](https://github.com/UsefulSoftwareCo/executor) | AI agent tooling, MCP, OpenAPI integrations, and sandboxed execution |
| [joelhooks/rat-stack](https://github.com/joelhooks/rat-stack) | Opinionated application architecture combining Effect, XState, and Alchemy |
| [alchemy-run/alchemy](https://github.com/alchemy-run/alchemy) | Infrastructure as Effects, domain modeling, and cloud deployment |
| [alchemy-run/distilled](https://github.com/alchemy-run/distilled) | Effect-native cloud provider SDKs and code generation |
| [TeamWarp/effect-mq](https://github.com/TeamWarp/effect-mq) | Background jobs, durable retries, queues, PostgreSQL, and Redis |
| [jdegoes/shem](https://github.com/jdegoes/shem) | Durable actors, typed functions, and agent architecture |
| [dmmulroy/rex-sdk](https://github.com/dmmulroy/rex-sdk) | Idiomatic service design, `Schema`, `Stream`, and `Scope` |
| [dmmulroy/cf-twitch](https://github.com/dmmulroy/cf-twitch) | Full-stack Cloudflare Workers and Alchemy application architecture |
| [dmmulroy/shaledb](https://github.com/dmmulroy/shaledb) | Distributed LSM key-value store on Cloudflare R2 and Durable Objects |
| [dmmulroy/cf-workflow-pool](https://github.com/dmmulroy/cf-workflow-pool) | Pre-warmed Cloudflare Workflows, concurrency, and Alchemy |
| [dmmulroy/pi-web-tools](https://github.com/dmmulroy/pi-web-tools) | AI agent web fetch/search tools and tracing |
| [livestorejs/livestore](https://github.com/livestorejs/livestore) | Local-first reactive SQLite & sync engine (`Fiber`, `Queue`, `Stream`, scoped resources, OTel) |
| [clavia-labs/tardigrade](https://github.com/clavia-labs/tardigrade) | Durable event-driven actor framework (`effect/reactivity` Atoms, `Schema`, `effect/cli`, SQLite/DO) |
| [yielded-dev/auth](https://github.com/yielded-dev/auth) | Composable auth, sessions, passkeys, and OAuth/OIDC (`effect/http-api`, `effect/jose/Jwks`, `@effect/sql-*`) |
| [Effectful-Tech/clanka](https://github.com/Effectful-Tech/clanka) | Idiomatic Effect v4 AI coding agent harness (`effect/ai`, ACP, MCP servers, session compaction) |
| [yielded-dev/agent](https://github.com/yielded-dev/agent) | Durable AI agent harness (`effect/ai/*`, `DurableStep`, Cloudflare Durable Objects, SQL storage) |
| [humanlayer/fold](https://github.com/humanlayer/fold) | Isomorphic coding-agent core, CLI, and OpenTUI with provider layers, subagents, and DO example |
| [tim-smart/chad](https://github.com/tim-smart/chad) | Self-editing Discord AI daemon & CLI with hot-swapped plugins, `effect/ai`, `effect/rpc`, and SQLite migrations |
| [mattpocock/cookout](https://github.com/mattpocock/cookout) | Modular Effect v4 backend app (`effect/http`, `@effect/sql-pg`, `@effect/tsgo`) |
| [Makisuo/bark](https://github.com/Makisuo/bark) | Desktop browser built end-to-end on Effect v4, `@effect/platform-node`, `effect/rpc`, `Stream`, and `@effect/ui` |
| [kitlangton/motel](https://github.com/kitlangton/motel) | Local OTel ingest daemon, SQLite store, `HttpApi`, MCP server, and TUI/web viewer |
| [neolectron/slayers](https://github.com/neolectron/slayers) | Reusable Effect v4 layers: `effect-debug` (`effect/ui` dashboard + MCP), `effect-kysely`, RBAC policy, tail-sampling |
