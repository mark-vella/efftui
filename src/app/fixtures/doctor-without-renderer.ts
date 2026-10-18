import { setRenderLibPath } from "@opentui/core"

import { runCli } from "@efftui/app/cli.ts"

setRenderLibPath("/nonexistent/libopentui.so")

runCli()
