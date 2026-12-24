// at: ./bad.test.ts
// expect: effectrc/no-global-writes-in-tests x4
const fakeFetch = () => Promise.resolve(new Response("ok"))

globalThis.fetch = fakeFetch
globalThis["fetch"] = fakeFetch
Object.assign(globalThis, { fetch: fakeFetch })
Object.defineProperty(globalThis, "fetch", { value: fakeFetch })

// at: ./good.test.ts
// accept: effectrc/no-global-writes-in-tests
const client = { fetch: globalThis.fetch }

client.fetch = () => Promise.resolve(new Response("ok"))

Object.assign(client, { retries: 1 })
