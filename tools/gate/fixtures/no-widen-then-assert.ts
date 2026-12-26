// at: ./bad.ts
// expect: effectrc/no-widen-then-assert
interface User {
  readonly id: string
}

export const readUser = (user: User): User => {
  const value: unknown = user

  return value as User
}

// at: ./good.ts
// accept: effectrc/no-widen-then-assert
interface User {
  readonly id: string
}

export const readUser = (user: User): User => user
