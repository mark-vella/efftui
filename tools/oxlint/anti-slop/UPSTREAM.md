# Vendored anti-slop Oxlint plugin

Source: [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop), commit `c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b` (`main`).
MIT licensed; the upstream notice is in `LICENSE`.

Copied from `skills/install-anti-slop/assets/anti-slop/` at that commit. 37 of the 38 blob hashes match the upstream revision; the one local deviation is listed below.

Installed paths:

- Generic plugin entry point: `tools/oxlint/anti-slop/index.ts` (plugin name `anti-slop`).
- Opt-in Effect plugin entry point: `tools/oxlint/anti-slop/effect/index.ts` (plugin name `anti-slop-effect`).
- Vendored readability rule: `tools/oxlint/anti-slop/vendor/eslint-stylistic/` (see its own `UPSTREAM.md`).

Registered in `oxlint.config.ts` under `jsPlugins` and `rules`. The Effect group is enabled because this repository depends directly on `effect` (`package.json`).

## Intentional deviations

- `effect/rules/no-service-constructor-imports.ts`: `isProjectLocalImport` also accepts `@efftui/` specifiers. Upstream treats only `./` and `../` as project-local and documents package aliases as a limitation; this repository imports across directories through the `@efftui/*` tsconfig path alias for `src/*`, so without the change the rule would only see sibling imports. Covered by the service-constructor case in `src/lint-policy.test.ts`. Keep this change when updating from upstream.

Every other plugin source file is byte-identical to the upstream revision above.
