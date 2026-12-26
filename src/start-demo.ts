import * as Function from "effect/Function"

import { runTui } from "./app/run-tui.ts"
import { appLayer } from "./app/runtime.ts"
import { withShowcase } from "./demo/showcase-process.ts"

runTui(Function.flow(appLayer, withShowcase))
