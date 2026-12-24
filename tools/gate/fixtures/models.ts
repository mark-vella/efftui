// at: ./clean.tla.ts
// accept: everything
type Phase = { readonly _tag: "Idle" } | { readonly _tag: "Running"; readonly count: number }

let phase: Phase = { _tag: "Idle" }

export const start = (): void => {
  if (phase._tag !== "Idle") {
    return
  }

  phase = { _tag: "Running", count: 0 }
}

export const step = (): void => {
  if (phase._tag !== "Running" || phase.count >= 2) {
    return
  }

  phase = { _tag: "Running", count: phase.count + 1 }
}

export const withinLimit = (): boolean => phase._tag === "Idle" || phase.count <= 2

// at: ./violation.tla.ts
// expect: tla
let count = 0

export const increment = (): void => {
  count += 1
}

export const withinLimit = (): boolean => count < 3
