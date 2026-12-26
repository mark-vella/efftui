// at: src/{probe}/service-use/unlisted.ts
// expect: react-hooks/rules-of-hooks x1
import * as Context from "effect/Context"

class Store extends Context.Service<Store, { readonly name: string }>()("fence/Store") {}

export const read = () => Store.use((store) => store.name)

// at: src/{probe}/service-use/listed.test.ts
// accept: react/rules-of-hooks, react-hooks/rules-of-hooks
import * as Context from "effect/Context"

class Store extends Context.Service<Store, { readonly name: string }>()("fence/Store") {}

export const read = () => Store.use((store) => store.name)
