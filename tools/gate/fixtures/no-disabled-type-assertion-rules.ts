// at: ./bad.ts
// expect: effectrc/no-disabled-type-assertion-rules x1
// oxlint-disable-next-line
const id = value as UserId

// at: ./good.ts
// accept: effectrc/no-disabled-type-assertion-rules
// SAFETY: validated by UserIdSchema at the HTTP boundary above.
const id = value as UserId
