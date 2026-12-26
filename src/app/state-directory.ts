import * as Config from "effect/Config"
import type * as Path from "effect/Path"

/** `$XDG_STATE_HOME/efftui/<name>`, or under `~/.local/state` when `XDG_STATE_HOME` is unset. */
export const stateDirectory = (path: Path.Path, name: string) =>
  Config.String("XDG_STATE_HOME").pipe(
    Config.orElse(() => Config.String("HOME").pipe(Config.map((home) => path.join(home, ".local", "state")))),
    Config.map((stateHome) => path.join(stateHome, "efftui", name)),
  )
