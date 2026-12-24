// at: ./bad.ts
// expect: effectrc/no-manual-tagged-construction x1
const err = { _tag: "NotFound" as const, id }

// at: ./good.ts
// accept: effectrc/no-manual-tagged-construction
const err = NotFound.make({ id })
