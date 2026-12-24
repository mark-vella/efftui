// at: packages/{probe}-c/package.json
{ "name": "@fence/c", "dependencies": { "effect": "catalog:runtime" } }

// at: packages/{probe}-c/src/bad.ts
// expect: effectrc/no-undeclared-package-import x2
import * as NodeServices from "@effect/platform-node/NodeServices"
import type { OxlintConfig } from "oxlint"

export const config: OxlintConfig = {}

export const layer = NodeServices.layer

// at: packages/{probe}-c/src/good.ts
// accept: effectrc/no-undeclared-package-import
import * as Effect from "effect/Effect"

import { readFileSync } from "node:fs"

export const read = Effect.sync(() => readFileSync("a.txt", "utf8"))
