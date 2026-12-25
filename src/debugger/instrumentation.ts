import { jsonLiteral } from "./json-literal.ts"

const instrumentationKey = "efftui/instrumentation"

export const instrumentationOwner = "@markvella/efftui"

export const instrumentationVersion = 4

export const instrumentationApi = `globalThis[${jsonLiteral(instrumentationKey)}]`

export const instrumentationSource = String.raw`(() => {
  const key = ${jsonLiteral(instrumentationKey)}
  const owner = ${jsonLiteral(instrumentationOwner)}
  const version = ${instrumentationVersion}

  const existing = globalThis[key]
  if (existing !== undefined) {
    const marked = existing !== null && typeof existing === "object"
    const foundOwner = marked && typeof existing.owner === "string" ? existing.owner : null
    const foundVersion = marked && typeof existing.version === "number" ? existing.version : null
    return foundOwner === owner && foundVersion === version
      ? { _tag: "AlreadyInstalled" }
      : { _tag: "Incompatible", owner: foundOwner, version: foundVersion }
  }

  const currentFiberKey = "~effect/Fiber/currentFiber"
  const fiberHook = Object.getOwnPropertyDescriptor(globalThis, currentFiberKey)
  if (fiberHook !== undefined && !fiberHook.configurable) return { _tag: "FiberHookTaken" }
  const chainedSet = fiberHook !== undefined && typeof fiberHook.set === "function" ? fiberHook.set : null

  const parentSpanKey = "effect/Tracer/ParentSpan"
  const stackFrameKey = "effect/References/CurrentStackFrame"
  const causeStackTraceKey = "effect/Cause/StackTrace"
  const fibers = []
  const firstSeenTimes = new WeakMap()
  let revealedDefects = new WeakSet()
  const state = { pauseOnDefects: false, reveal: null, lastPrimitiveDefect: null }

  const contextOf = (fiber) => (fiber && fiber.context && fiber.context.mapUnsafe) || new Map()

  const parseLocation = (line) => {
    const match = /^at (?:.*) \((.*):(\d+):(\d+)\)$/.exec(line) || /^at (.*):(\d+):(\d+)$/.exec(line)
    if (!match) return null
    const path = match[1].startsWith("file://") ? decodeURIComponent(new URL(match[1]).pathname) : match[1]
    return { path, line: Number(match[2]), column: Number(match[3]) }
  }

  const frameLocation = (frame) => {
    for (let cursor = frame; cursor; cursor = cursor.parent) {
      const trace = typeof cursor.stack === "function" ? cursor.stack() : undefined
      const location = trace ? parseLocation(String(trace).trim()) : null
      if (location) return location
    }
    return null
  }

  const spansOf = (fiber) => {
    const out = []
    const context = contextOf(fiber)
    let span = context.get(parentSpanKey)
    let frame = context.get(stackFrameKey)
    while (span) {
      if (span._tag !== "Span") {
        out.push({ span, location: null })
        break
      }
      let location = null
      for (let cursor = frame; cursor; cursor = cursor.parent) {
        if (cursor.name !== span.name) continue
        const trace = typeof cursor.stack === "function" ? cursor.stack() : undefined
        location = trace ? parseLocation(String(trace).trim()) : null
        frame = cursor.parent
        break
      }
      out.push({ span, location })
      span = span.parent && span.parent._tag === "Some" ? span.parent.value : undefined
    }
    return out
  }

  const describeSpan = ({ span, location }) =>
    span._tag === "Span"
      ? { _tag: "Span", spanId: span.spanId, traceId: span.traceId, name: span.name, location }
      : { _tag: "ExternalSpan", spanId: span.spanId, traceId: span.traceId }

  const attributesOf = ({ span }) => {
    const out = Object.create(null)
    if (span._tag === "Span" && span.attributes) span.attributes.forEach((value, name) => { out[name] = value })
    return out
  }

  const dieReasonOf = (exit) => {
    if (!exit || exit._tag !== "Failure" || !exit.cause) return undefined
    return (exit.cause.reasons || []).find((reason) => reason && reason._tag === "Die")
  }

  const isFirstSighting = (defect) => {
    if ((typeof defect === "object" && defect !== null) || typeof defect === "function") {
      if (revealedDefects.has(defect)) return false
      revealedDefects.add(defect)
      return true
    }
    const repeated = state.lastPrimitiveDefect !== null && Object.is(state.lastPrimitiveDefect.value, defect)
    state.lastPrimitiveDefect = { value: defect }
    return !repeated
  }

  const pauseOnDefect = (fiber, die) => {
    const values = Object.create(null)
    values["Fiber Defect"] = die.defect
    state.reveal = { location: frameLocation(die.annotations && die.annotations.get(causeStackTraceKey)), values }
    const resumedFiber = current
    current = fiber
    debugger
    current = resumedFiber
  }

  const onExit = (fiber, exit) => {
    const die = dieReasonOf(exit)
    if (state.pauseOnDefects && die && isFirstSighting(die.defect)) pauseOnDefect(fiber, die)
    const index = fibers.indexOf(fiber)
    if (index > -1) fibers.splice(index, 1)
  }

  const track = (fiber) => {
    if (!fiber || fiber._exit || firstSeenTimes.has(fiber)) return
    firstSeenTimes.set(fiber, Date.now())
    fibers.push(fiber)
    fiber.addObserver((exit) => onExit(fiber, exit))
    if (fiber._children) fiber._children.forEach((child) => track(child))
  }

  const trackChildren = () => {
    for (let i = 0; i < fibers.length; i++) {
      if (fibers[i]._children) fibers[i]._children.forEach((child) => track(child))
    }
  }

  let current = globalThis[currentFiberKey]
  Object.defineProperty(globalThis, currentFiberKey, {
    configurable: true,
    get: () => current,
    set: (fiber) => {
      current = fiber
      track(fiber)
      if (chainedSet !== null) chainedSet.call(globalThis, fiber)
    }
  })
  track(current)

  const setPauseOnDefects = (enabled) => {
    if (enabled) {
      revealedDefects = new WeakSet()
      state.lastPrimitiveDefect = null
    }
    state.pauseOnDefects = enabled
    return enabled
  }

  const describeFiber = (fiber) => {
    const top = spansOf(fiber)[0]
    const firstSeenAt = firstSeenTimes.get(fiber)
    const topSpan = top && top.span._tag === "Span" ? top : null
    return {
      id: fiber.id,
      current: fiber === current,
      interruptible: fiber.interruptible === true,
      interrupted: fiber._interruptedCause !== undefined,
      children: fiber._children ? Array.from(fiber._children, (child) => child.id) : [],
      firstSeenAt,
      seenFor: Date.now() - firstSeenAt,
      span: topSpan ? topSpan.span.name : null,
      location: topSpan ? topSpan.location : null
    }
  }

  globalThis[key] = {
    owner,
    version,
    context: () => {
      const out = Object.create(null)
      contextOf(current).forEach((service, serviceKey) => { out[serviceKey] = service })
      return out
    },
    spanStack: () => spansOf(current).map(describeSpan),
    spanAttributes: (index) => {
      const entry = spansOf(current)[index]
      return entry ? attributesOf(entry) : Object.create(null)
    },
    fibers: () => {
      trackChildren()
      return fibers.map(describeFiber)
    },
    fiberSpanAttributes: () => {
      const out = Object.create(null)
      fibers.forEach((fiber) => {
        const top = spansOf(fiber)[0]
        if (top && top.span._tag === "Span") out[fiber.id] = attributesOf(top)
      })
      return out
    },
    interruptFiber: (id) => {
      const fiber = fibers.find((candidate) => candidate.id === id)
      if (!fiber) return false
      fiber.interruptUnsafe(fiber.id)
      return true
    },
    pauseOnDefects: () => state.pauseOnDefects,
    setPauseOnDefects: (enabled) => setPauseOnDefects(enabled === true),
    takeReveal: () => {
      const reveal = state.reveal
      state.reveal = null
      return {
        location: JSON.stringify(reveal ? reveal.location : null),
        values: reveal ? reveal.values : Object.create(null)
      }
    }
  }
  return { _tag: "Installed" }
})()`
