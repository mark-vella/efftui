# Add a package when a boundary is real

Read this when you add a package or an app, import one package from another, or need the DOM or JSX.

## Principle

A package arrives with its first file and its first caller. It exists to stop something: a vendor's types from reaching the domain, or one app from reading another app's files. Imports go one way.

| Folder | Holds | May import |
| --- | --- | --- |
| `packages/<domain>` | Rules, service interfaces, domain errors | Other domain packages |
| `packages/<domain>-<vendor>` | One implementation of a service | Its domain package, the vendor |
| `apps/<name>` | Entry point, layers, replies | Everything above |
| `infra/<stack>` | Cloud resources | What it deploys |

## Harm

- An empty package is a guess about a boundary nobody has needed yet. Moving it later costs more than waiting.
- A relative path into another package skips its `exports`, so a private file becomes public by accident.
- `effect` resolves from the root without a declaration. The package breaks on the day it moves.

## Example

Three files make a package. `exports` points at source, so there is no build, no `paths`, no project references and no barrel file.

```json packages/pricing/package.json
{
  "name": "@acme/pricing",
  "private": true,
  "type": "module",
  "exports": {
    "./*": "./src/*.ts"
  },
  "dependencies": {
    "effect": "catalog:runtime"
  },
  "devDependencies": {
    "@effect/vitest": "catalog:development"
  }
}
```

```ts packages/pricing/src/Prices.ts
import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"

export interface IPrices {
  readonly centsFor: (item: string) => Effect.Effect<number>
}

/** Knows what an item costs. */
export class Prices extends Context.Service<Prices, IPrices>()("@acme/pricing/Prices") {}
```

A package with tests declares `@effect/vitest`, even though the root installs it. A caller declares the package, runs `pnpm install`, and imports it by name.

```json apps/shop/package.json
{
  "name": "@acme/shop",
  "private": true,
  "type": "module",
  "exports": {
    "./*": "./src/*.ts"
  },
  "dependencies": {
    "@acme/pricing": "workspace:*",
    "effect": "catalog:runtime"
  }
}
```

```ts apps/shop/src/total.ts
import * as Effect from "effect/Effect"

import { Prices } from "@acme/pricing/Prices"

/** Adds up what the items cost. */
export const total = Effect.fn("total")(function* (items: ReadonlyArray<string>) {
  const prices = yield* Prices
  const cents = yield* Effect.forEach(items, prices.centsFor, { concurrency: 4 })

  return cents.reduce((sum, price) => sum + price, 0)
})
```

The service key is the package name and the file: `@acme/pricing/Prices`.

**DOM or JSX.** The root `tsconfig.json` has neither, on purpose. Give that package its own:

```json
{
  "extends": "../../tsconfig.json",
  "compilerOptions": { "lib": ["ESNext", "DOM"], "jsx": "react-jsx" },
  "include": ["**/*.ts", "**/*.tsx"],
  "exclude": ["dist", "node_modules"]
}
```

In the same change, add `apps/web` to the root `exclude`, and add the script `"gate:web-types": "tsrs --noEmit -p apps/web"`. `pnpm gate` runs every `gate:*` script.

**Build output.** An internal package has none. An app that ships uses a bundler, which follows `exports` to source.

## What enforces it

| Mistake | Stopped by |
| --- | --- |
| A path into another package's files | `effectrc/no-cross-package-internals` |
| An import nobody declared | `effectrc/no-undeclared-package-import`, or typecheck for a workspace package |
| Files that import each other | `import/no-cycle` |
| Packages that depend on each other | `pnpm install` |
| A version range | `test/workspace.test.ts` |

## Falls short

- Nothing knows your layers. To keep a vendor out of the domain, add a `no-restricted-imports` entry for that folder in `oxlint.config.ts`, with a fixture in `tools/fence/`.
- A `paths` alias in `tsconfig.json` can point into another package, and no rule sees it.
- Nothing reports a package that the root `tsconfig.json` excludes and no `gate:*` script checks.

## Cut it when

The package's only caller could hold the file.
