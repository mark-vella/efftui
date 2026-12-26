# Configuration

`$XDG_CONFIG_HOME/efftui/config.json`, or `~/.config/efftui/config.json`. Every key is optional. A file
that does not parse, or has an unknown key, is ignored as a whole: the TUI starts with the defaults and shows why.

| Key                         | Default         | Value                                                                                                                                                       |
| --------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keybinds`                  | `{}`            | Command name to keys. See below.                                                                                                                            |
| `keybinds.leader`           | `"ctrl+x"`      | Exactly one key.                                                                                                                                            |
| `server.host`               | `"127.0.0.1"`   | Host the DevTools server binds.                                                                                                                             |
| `server.port`               | `34437`         | `0` to `65535`. Also the port that names the session to the agent CLI and that `efftui serve` collects on.                                                  |
| `server.apiIdleTimeout`     | `120`           | Seconds the session API keeps an idle connection open, `0` to `255`; `0` never closes it.                                                                   |
| `server.cors`               | `[]`            | Browser origins the session API accepts besides `localhost` and `127.0.0.1` ones.                                                                           |
| `metrics.pollInterval`      | `500`           | Milliseconds between metrics requests: `250`, `500`, `1000`, `2000` or `5000`.                                                                              |
| `debugger.agentIdleTimeout` | `180`           | Seconds an agent may hold the debugger without a request before it is detached.                                                                             |
| `theme`                     | `"tokyo-night"` | A theme id from [Themes](./themes.md). `ctrl+x t` opens a picker that previews each theme as you move to it. A theme kept in the picker wins over this key. |
| `debug.spanStackIgnoreList` | `[]`            | Glob patterns of span names the Span Stack folds into one row.                                                                                              |
| `editor`                    | unset           | Command that opens a source location, with `{file}` and optional `{line}` and `{column}`. Unset: `$VISUAL`, then `$EDITOR`.                                 |

A keybind value is a key (`"ctrl+x"`, `"tab"`, `"<leader>pm"`), a list of keys, or `false` or `"none"` to unbind.
Key names are lower case. Write an upper-case letter with shift, as `"shift+r"`; the config rejects `"R"`. Command names
are the keys of `Definitions` in `src/keymap/keybind.ts`, such as `tracer_reset` or `value_copy`.

```json
{
  "keybinds": { "leader": "ctrl+a", "tracer_reset": "shift+r", "value_copy": ["y", "c"] },
  "server": { "port": 34500 },
  "metrics": { "pollInterval": 1000 },
  "theme": "github-light",
  "debug": { "spanStackIgnoreList": ["http.*"] },
  "editor": "code -g {file}:{line}:{column}"
}
```

The TUI logs to `$XDG_STATE_HOME/efftui/log/tui.log` (`~/.local/state` when unset), and `efftui serve` to `serve.log`
beside it. `ctrl+x e` exports the spans and metrics to `$XDG_STATE_HOME/efftui/exports/<time>.json`, and a headless
session writes the same export when it stops with spans. It never overwrites an export: a second one in the
same millisecond is written as `<time>-2.json`. The theme kept in the picker is saved to
`$XDG_STATE_HOME/efftui/state.json` and the next run starts in it; delete that file to go back to the `theme`
key.

The built-in themes and how they are built are listed in [Themes](./themes.md).
