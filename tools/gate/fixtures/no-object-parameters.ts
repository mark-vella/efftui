// at: ./bad.ts
// expect: effectrc/no-object-parameters x1
const save = (payload: object) => persist(payload)

// at: ./good.ts
// accept: effectrc/no-object-parameters
const save = (payload: UserRecord) => persist(payload)
