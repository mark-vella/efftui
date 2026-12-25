import * as Config from "effect/Config"
import * as Function from "effect/Function"
import type * as Path from "effect/Path"

/** `$XDG_STATE_HOME/efftui/<name>`, or under `~/.local/state` when `XDG_STATE_HOME` is unset. */
export const stateDirectory: {
  (name: string): (path: Path.Path) => Config.Config<string>
  (path: Path.Path, name: string): Config.Config<string>
} = Function.dual(2, (path: Path.Path, name: string) =>
  Config.String("XDG_STATE_HOME").pipe(
    Config.orElse(() => Config.String("HOME").pipe(Config.map((home) => path.join(home, ".local", "state")))),
    Config.map((stateHome) => path.join(stateHome, "efftui", name)),
  ),
)
