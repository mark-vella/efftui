// at: ./bad.ts
// expect: effectrc/no-reduce-accumulator-copy x1
const items: ReadonlyArray<string> = []

export const ids = items.reduce<ReadonlyArray<string>>((all, item) => all.concat(item), [])

// at: ./good.ts
// accept: effectrc/no-reduce-accumulator-copy
const items: ReadonlyArray<number> = []

export const total = items.reduce((sum, item) => sum + item, 0)
