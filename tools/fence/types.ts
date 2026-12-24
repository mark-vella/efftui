// at: src/{probe}/types/types.ts
// expect: typescript/consistent-type-assertions x1, typescript/consistent-type-definitions x2, typescript/no-empty-object-type x1, no-underscore-dangle x1
export interface Point {
  readonly x: number
}

export interface Empty {}

export type NoFields = { readonly Closed: {} }

// SAFETY: the fence plants this assertion.
export const point = JSON.parse("{}") as Point

export const read = (libc: { readonly __error: number; readonly __other: number }) => libc.__error + libc.__other

// at: src/{probe}/types/spread.ts
// expect: typescript/no-misused-spread x1
class Counter {
  readonly count = 1

  next() {
    return this.count + 1
  }
}

export const copied = { ...new Counter() }

// at: src/{probe}/types/plain-spread.ts
// accept: typescript/no-misused-spread
export const copy = (point: { readonly x: number }) => ({ ...point })

// at: src/{probe}/types/idioms.ts
// expect: oxc/no-map-spread x1, require-yield x1, unicorn/consistent-function-scoping x1
const rows = [{ name: "a", size: 1 }]

export const renamed = rows.map((row) => ({ ...row, name: "x" }))

export const empty = function* () {
  return 1
}

export const outer = (n: number) => {
  const double = (m: number) => m * 2

  return double(n)
}

// at: src/{probe}/types/returns.ts
// expect: typescript/consistent-return x1
export const first = (n: number) => {
  if (n > 0) {
    return n
  }

  return
}
