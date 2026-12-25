import { runTui } from "./app/run-tui.ts"
import { appLayer } from "./app/runtime.ts"
import { withShowcase } from "./demo/showcase-process.ts"

runTui((terminal) => terminal.pipe(appLayer, withShowcase))
