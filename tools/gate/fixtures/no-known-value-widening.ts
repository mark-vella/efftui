// at: ./bad.ts
// expect: effectrc/no-known-value-widening x1
const ports: Record<string, number> = { http: 80, https: 443 }

// at: ./good.ts
// accept: effectrc/no-known-value-widening
const ports = { http: 80, https: 443 } satisfies Record<string, number>
