// at: packages/{probe}-a/package.json
{ "name": "@fence/a", "exports": { "./*": "./src/*.ts" } }

// at: packages/{probe}-a/src/value.ts
export const value = 1

// at: packages/{probe}-a/test/deep/helper.ts
export const helper = 1

// at: packages/{probe}-b/package.json
{ "name": "@fence/b" }

// at: packages/{probe}-b/src/nested/bad.ts
// expect: effectrc/no-cross-package-internals x5
import type { helper } from "../../../{probe}-a/test/deep/helper.ts"

export { value } from "../../test/../../{probe}-a/src/value.ts"

export * from "../../../../oxlint.config.ts"

export const load = () => import("../../../{probe}-a/src/value.ts")

export type Helper = typeof helper | typeof import("../../../{probe}-a/test/deep/helper.ts").helper

// at: packages/{probe}-b/src/nested/good.ts
// accept: effectrc/no-cross-package-internals
export { own } from "../own.ts"

export { default as manifest } from "../../package.json"

export * from ".."

// at: packages/{probe}-b/src/own.ts
// accept: effectrc/no-cross-package-internals
export const own = 1

// at: packages/{probe}-b/src/index.ts
export { own } from "./own.ts"

// at: ./bad.ts
// expect: effectrc/no-cross-package-internals x1
export { value } from "../../packages/{probe}-a/src/value.ts"
