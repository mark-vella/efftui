// at: ./bad.tsx
// expect: effectrc/require-use-effect-arguments x1
import { useEffect } from "react"

export const useSync = (sync: () => void) => {
  useEffect(() => {
    sync()
  })
}

// at: ./good.tsx
// accept: effectrc/require-use-effect-arguments
import { useEffect } from "react"

export const useSync = (sync: () => void) => {
  useEffect(() => {
    sync()
  }, [sync])
}
