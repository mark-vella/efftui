import { runCli } from "@efftui/app/cli.ts"

Bun.plugin({
  name: "cli-defect",
  setup(build) {
    build.onLoad({ filter: /\/src\/cli\/agent\.ts$/ }, () => ({
      contents:
        'import { Effect } from "effect"; export const info = () => Effect.die(new Error("CLI_DEFECT_SENTINEL"))',
      loader: "ts",
    }))
  },
})

runCli()
