import { runCli } from "@efftui/app/cli.ts"
import { setRenderLibPath } from "@opentui/core"

setRenderLibPath("/nonexistent/libopentui.so")

runCli()
