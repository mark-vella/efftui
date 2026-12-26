// at: src/{probe}/react/Elements.tsx
// expect: react/forbid-elements x2
// accept: react/no-unknown-property, react/react-in-jsx-scope
export const Raw = ({ name }: { readonly name: string }) => (
  <box flexDirection="row">
    <text>{name}</text>
    <b>{name}</b>
  </box>
)

// at: src/{probe}/react/Nested.tsx
// expect: react/no-unstable-nested-components x1
export const Panel = ({ name }: { readonly name: string }) => {
  const Inner = () => <box title={name} />

  return <Inner />
}

// at: src/{probe}/react/Matched.tsx
// accept: react/no-unstable-nested-components
export const Rows = ({ on }: { readonly on: (view: { readonly onSome: () => unknown }) => unknown }) => (
  <box>{on({ onSome: () => <box /> })}</box>
)

// at: src/{probe}/react/hooks.ts
// expect: react-hooks/rules-of-hooks x1
import * as Context from "effect/Context"

class Store extends Context.Service<Store, { readonly name: string }>()("fence/Store") {}

export const read = () => Store.use((store) => store.name)

// at: src/{probe}/react/hooks.test.ts
// accept: react/rules-of-hooks, react-hooks/rules-of-hooks
import * as Context from "effect/Context"

class Store extends Context.Service<Store, { readonly name: string }>()("fence/Store") {}

export const read = () => Store.use((store) => store.name)
