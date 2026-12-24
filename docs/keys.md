# Keys

`?` lists every binding. The conventions follow lazygit:

| Keys                                             | Action                                                                                                                                                                        |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[` / `]`                                        | Previous or next section, wrapping at both ends                                                                                                                               |
| `v` / `shift+v`                                  | Next or previous view of the section, wrapping at both ends                                                                                                                   |
| `tab` / `shift+tab`                              | Move focus between a view's data and its details                                                                                                                              |
| `j` / `k` with the details focused               | Scroll the details; in the Tracer's Tree and Waterfall, the Metrics Tree and the debug sections, move the details cursor that `y` copies                                      |
| `j` / `k`, `h` / `l`                             | Move, collapse, expand                                                                                                                                                        |
| `enter` / `space`                                | Tracer Tree: `enter` expands the selected row, `space` expands or collapses it; `enter` also expands a Metrics Tree row, and expands or collapses a row in the debug sections |
| `g` / `r`                                        | Tree: go to the newest span, clear the span tree (`r` also in Operations and the Heatmap)                                                                                     |
| `s` / `enter`                                    | Clients: start or stop the DevTools server, make the selected client active                                                                                                   |
| `y` / `o`                                        | Copy the selected value, open its source location                                                                                                                             |
| `s` / `shift+s` / `g`                            | Operations: sort by the next column, reverse the order, go to the first row                                                                                                   |
| `h` `j` `k` `l` / `g` / `n` / `shift+n`          | Heatmap: move the cursor, go to the busiest cell, count the next or previous span name                                                                                        |
| `+` / `-`, `<` / `>`, `0`, `f`, `t`              | Waterfall: zoom, pan, fit the trace, follow running spans, one trace or every trace; `=` also zooms in, `shift+h` / `shift+l` also pan                                        |
| `j` / `k`, `h` / `l`, `g`, `enter`               | Waterfall: select, collapse or expand, go to the newest trace, open the selected span in an editor                                                                            |
| `j` / `k`, `h` / `l`                             | Flame: widest box below, box above, previous or next box on the row                                                                                                           |
| `enter` / `0` / `t`                              | Flame: zoom to the selected box, reset the zoom, all traces or the waterfall's trace                                                                                          |
| `j` / `k`, `y`                                   | Charts: select the next or previous metric (the Tree and Charts share one selection), copy its latest value                                                                   |
| `r` / `p` / `+` / `-`                            | Metrics, with either focus: clear and pause, resume, poll less or more often                                                                                                  |
| `x` / `i`                                        | Fibers: interrupt the selected fiber; Span Stack: turn the ignore list on or off                                                                                              |
| `ctrl+x`                                         | Leader menu, with a which-key panel                                                                                                                                           |
| `ctrl+x p` then `c t m x s f b`                  | Go to a section; `ctrl+x p e` goes to the Tracer's Waterfall                                                                                                                  |
| `ctrl+x t`                                       | Choose a theme: type to filter, `up` / `down` (or `ctrl+p` / `ctrl+n`) to preview, `enter` to keep, `esc` to restore                                                          |
| `ctrl+x e`                                       | Export the spans and metrics to a JSON file                                                                                                                                   |
| `ctrl+x s s` / `ctrl+x s x`                      | Start or stop the DevTools server                                                                                                                                             |
| `ctrl+x d a` / `d d` / `d p` / `d e` / `d g`     | Debug: attach, detach, pause or resume, pause on defects, agent debugger control; see [Debug a running program](./debugging.md)                                               |
| `enter`                                          | Attach dialog: attach                                                                                                                                                         |
| `esc`                                            | Close a dialog or the help                                                                                                                                                    |
| `j` / `k`, `pageup` / `pagedown`, `home` / `end` | Help: scroll, page, go to the top or the bottom                                                                                                                               |
| `q` / `ctrl+c`                                   | Quit; `ctrl+c` quits from the help and dialogs too                                                                                                                            |

`down` / `up` work as `j` / `k` wherever those move, and `left` / `right` as `h` / `l` in the Heatmap and the Flame.
`home` works as `g` in the Tree, Operations and the Heatmap. Each command can be rebound; see
[Configuration](./configuration.md).

Keys that arrive together, such as `tab` then `j` in one burst, each act on the pane the key before moved to. The
exception is `?`: a key in the same burst after it neither moves the pane nor scrolls the help. `y` on a row that
shows no value copies nothing and says so.

**Header.** The top row shows the server's state, the active client and the client count, and once spans arrive the
retained traces and spans; on a narrow row the client's name goes first. Below it the section row
highlights the current section and the view row underlines the current view, each with the keys that change it, then
one blank row before the panes. A section with one view reads `only view`. Remapped keys show in these legends and in
the status line.

**Views.** A section can show its data in more than one view: the Tracer has Tree, Operations, Heatmap, Waterfall and
Flame, and Metrics has Tree and Charts. The first view of each section is the extension's; the others show the same
spans and metrics another way. `v` and `shift+v` switch views, each section keeps its view while another shows, and the
status line offers `v view` on every such section.

**Focus.** Focus is on a view's data or on its details; the focused frame's border and title take the theme's accent,
and the other frame's do not. Every view has details, so focus stays on the details when you move to another section
or view. Help, the leader menu, the attach dialog and the theme picker leave focus where it was when they close.

**Clients.** The list shows each client with its active marker, name, id and how long ago it connected, under the
server's state and above a connection log: the server listening, stopping or failing, and each client connecting,
disconnecting or being made active, newest first, for this session. The Selected client details show the client under
the cursor: whether it is active, when it connected, and the URL it reached the server on. The selected row stays drawn
while the details have focus.

**Tree.** One row per span, newest root first, with its duration and outcome (`OK`, `FAILED`, `RUNNING`, `LAST SEEN` or
`EXTERNAL`); `▸` opens a span's children, `▾` closes them and `·` marks a span without children. A running span's time
so far ends in `+` and counts up while the Tree shows it. A span still running when its app disconnects reads
`LAST SEEN`: its time stops at the disconnect, still with `+` since it never reported an end, and the Waterfall,
Operations and Flame count it apart from running spans. The spans of apps still connected keep running. The line under the rows says which rows show, how many hide above and below,
and which is selected. Selected span holds the span's facts: its outcome and every error of a failure, how it compares
with the ended spans of the same name in every retained trace (ties counted apart, the span itself left out), its
trace, span and parent ids, its attributes and its events with their offsets. Effect v4 sends no source location or
success value, so the details say `not sent` and `succeeded`. With the details focused, `j` and `k` move a cursor over
every line, and `y` copies the line under it when it has a value: an id, an error, an attribute value, an event or one
of its attribute values, each whole even where the details shorten it. A value too wide for its line, or longer than
512 characters, ends after its last whole word with ` …`, so a number or an id is never cut.

**Operations.** One row per span name with its count, err%, p50, p95, total, self time, max and running spans, longest
total first. A running span counts but stays out of the latencies, err% counts ended spans, total counts a span nested
in one of the same name once, and self time leaves out the time its children cover, even when they overlap. A quantile
takes one of three forms, and the line above the table lists the ones its p50 and p95 show as `≤ bound`, `> open` and
`= max`. `≤` is a log-bucket bound, rounded up to the shown digits: the true nearest-rank value is at most that, and
when every duration is above 0 it is less than 7% below it; a duration of 0 or less leaves only the upper bound. `>` is a
quantile in the last, open bucket, above about 944 s: it shows the bucket's lower edge, rounded down, and the true value
is above that by an unknown amount. A quantile whose rank is the last one is the maximum itself, exact and unmarked in
the table, so with fewer than 100 ended spans Selected operation reads p99 as `= max`. Selected operation adds ended,
failed, p99, min and max. A duration too large for a number reads `—`, and a span that ends before it starts reads
negative. At 80 columns Operations keeps every column and a short bar.

**Heatmap.** Each ended span counts in one cell: its column is when it ended, in tidy time steps from the oldest
ended span to the newest, and its row is how long it took, slowest at the top, on a log scale from just below the
fastest span to just above the slowest. Every duration band is the same height, and empty bands fill the rows left
over. A cell darkens with the log of its count against the busiest cell's, so a cell of one or two spans still shows.
The cursor is a solid accent cell; it starts on the busiest cell and goes back there after `r` or once its spans leave
the pane. Selected cell shows the cursor cell's band as `> lower and ≤ upper`, each end rounded outward, when its spans
ended before the newest span, its span count and its span names, and `y` copies that with the cell's time range as UTC
times. `n` and `shift+n` count one span name at a time, the most frequent first, on the same axes, and the line above
the chart says how many of the ended spans that is; the cursor stays on its cell if that name has spans there, and
otherwise goes to the name's busiest cell. Running spans stay out until they end.

**Waterfall.** The spans of one trace on its own time axis, oldest first, each row with its duration, outcome and a bar
drawn to an eighth of a cell under a ruler that counts from the trace root's start. It opens on the trace of the span
selected in the Tree, with that span selected, or on the newest trace with its root selected, until `t` chooses one
trace or every trace; that choice then stays, and so does a span you select. The line above the rows names the trace's
place among the retained traces, its span count, the time shown, `zoomed` when the window is narrower than the trace,
and whether it follows running spans, in shorter words when the pane is narrow. A running span's time so far ends in `+`
and grows with the clock. Selected span holds the same facts as the Tree's, with the span's start and end counted from
the trace root's start, negative for a child that starts before its root (from the first timed span when the root comes
from another process, and from the first span with every trace shown), and the details cursor and `y` work the same way.

**Flame.** An icicle of every retained trace merged by the path of span names from the root, the longest first; width is
total time, not a timeline. Each box reads `name · total`, with `+` while a call has not ended (running, or last seen
running), or its name alone when that is all that fits. The top two rows are framed; a framed box where any call failed starts with a red `▌`, and a deeper one is
tinted red. The graph takes about two thirds of the height, with two-row boxes when the terminal is wide, and the line
under it says which depths show of how many. Selected path · aggregate shows the path's calls, failures, running, last
seen running and external calls, total and self time, the mean of its ended calls, and its share of the parent's time, or of the parent's
child time when the children overlap. It lists each child with its calls, total, mean, failures and running calls, and
the time no child covers, without a sum, since overlapping children can add up to more than the path. It aggregates
spans by name, so it names no one trace ID or attribute set. `t` shows only the trace selected in the waterfall, or the
newest one, and `y` copies the name path.

**Metrics.** Tree and Charts show the same polled metrics and share one selection, so moving in one moves the other.
The summary line names the polling state, the client, the series count, the interval and the time of the last poll; it
says `Stale` when the client has not replied for three intervals (at least three seconds). The Tree's details describe
the selected metric: kind, unit, value, description, tags, quantiles and source. A histogram's p50, p95 and p99 are the
nearest-rank buckets of all its observations since the client started, never values inside a bucket; a summary's
quantiles are the client's own, over a window it does not report, while its count, sum, min and max are lifetime.

**Charts.** One row per metric with a sparkline and its latest value, and the selected metric's details: its lifetime
figures, its Distribution (histogram buckets `(lower, upper]`, frequency values, summary quantiles) and its History: a
counter's rate per second and a histogram's mean per poll interval, a gauge's value and a summary's lowest and highest
quantile at each poll. The History's time axis counts back from the last poll by the real time between the polls it
draws, so an interval change or a missed reply does not stretch it. Below 100 columns the list sits above, and the
Distribution and History panels side by side form the details, which `tab` focuses together and `j` / `k` scroll. `r`
(clear and pause), `p` (resume) and `+` / `-` (poll interval) work with either focus. The poller keeps the last 120
polls of every metric (a minute at 500 ms) and clears them with the views when another client becomes active or `r`
clears the metrics.

The layout fits 80x12. From 100 columns the Clients details sit beside the list, 36% of the width and 34 to 60
columns; narrower, they sit five rows high below it, and go back beside it when that would leave the list's frame
under four rows, so a config problem or a notice above the status line never hides them. The Tracer's Tree,
Operations, Heatmap and Waterfall, the Metrics Tree and the debug sections put their details beside the data from 100
columns the same way; narrower, the details sit eight rows high below (five for the Heatmap and the debug sections) and
show a summary until they have focus, and a short terminal shrinks them to one line before the data loses its rows. The Flame always
puts its details below the graph, in full from 100 columns and as a summary until they have focus when narrower.
