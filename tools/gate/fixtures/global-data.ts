// at: ./bad.ts
// expect: effectrc/global-data x2
export let attempts = 0

export const cache = new Map<string, string>()

export const remember = (id: string, name: string) => {
  attempts += 1
  cache.set(id, name)
}

// at: ./good.ts
// accept: effectrc/global-data
const cache = new Map<string, string>()

export const names: ReadonlyMap<string, string> = new Map([["1", "Ada"]])

export const remember = (id: string, name: string) => {
  cache.set(id, name)
}
