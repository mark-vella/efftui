// at: ./bad.ts
// expect: effectrc/no-unknown-parameters x1
const handleEvent = (payload: unknown) => decodeEvent(payload)

// at: ./good.ts
// accept: effectrc/no-unknown-parameters
const handleEvent = (event: DomainEvent) => processEvent(event)
