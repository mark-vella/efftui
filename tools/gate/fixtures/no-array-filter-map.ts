// at: ./bad.ts
// expect: effectrc/no-array-filter-map x1
const users: ReadonlyArray<{ readonly active: boolean; readonly name: string }> = []

export const names = users.filter((user) => user.active).map((user) => user.name)

// at: ./good.ts
// accept: effectrc/no-array-filter-map
const users: ReadonlyArray<{ readonly active: boolean; readonly name: string }> = []

export const names = users.flatMap((user) => (user.active ? [user.name] : []))
