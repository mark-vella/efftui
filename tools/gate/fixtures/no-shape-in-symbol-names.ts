// at: ./bad.ts
// expect: effectrc/no-shape-in-symbol-names x1
interface UserShape {
  readonly id: string
}

// at: ./good.ts
// accept: effectrc/no-shape-in-symbol-names
interface User {
  readonly id: string
}
