import * as Function from "effect/Function"
import type * as Option from "effect/Option"
import type { ReactNode } from "react"

import type { Pane } from "@efftui/app/machine.ts"
import type { Viewport } from "@efftui/app/scroll.ts"
import type { BoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/react"

import { DetailsRegion } from "./DetailsRegion.tsx"
import type { DetailsView } from "./details.ts"
import { paneFrame } from "./frame.ts"
import { headerRows, isMeasured, split } from "./layout-budget.ts"
import type { DetailsKind, Split } from "./layout-budget.ts"
import { useTheme } from "./use-theme.ts"

const statusRows = 1

export const useShownLayout: {
  (kind: DetailsKind): (measured: Split) => Split
  (measured: Split, kind: DetailsKind): Split
} = Function.dual(2, function useShownLayout(measured: Split, kind: DetailsKind): Split {
  const terminal = useTerminalDimensions()

  return isMeasured(measured.main)
    ? measured
    : split({ columns: terminal.width, rows: Math.max(terminal.height - headerRows - statusRows, 0) }, kind)
})

export const SplitPane = ({
  title,
  kind,
  layout: measured,
  focus,
  onResize,
  details,
  detailsTop,
  detailsCursor,
  children,
}: {
  readonly title: string
  readonly kind: DetailsKind
  readonly layout: Split
  readonly focus: Pane
  readonly onResize: (body: Viewport) => void
  readonly details: DetailsView
  readonly detailsTop: number
  readonly detailsCursor: Option.Option<number>
  readonly children: ReactNode
}) => {
  const theme = useTheme()
  const layout = useShownLayout(measured, kind)

  return (
    <box
      flexGrow={1}
      flexDirection={layout.beside ? "row" : "column"}
      overflow="hidden"
      onSizeChange={function (this: BoxRenderable) {
        onResize({ columns: this.width, rows: this.height })
      }}
    >
      <>
        <box
          width={layout.main.columns}
          height={layout.main.rows}
          flexShrink={0}
          flexDirection="column"
          paddingX={layout.roomy ? 1 : 0}
          overflow="hidden"
          {...paneFrame(theme, title, focus === "main")}
        >
          {children}
        </box>
        <DetailsRegion
          view={details}
          layout={layout}
          focused={focus === "details"}
          top={detailsTop}
          cursor={detailsCursor}
        />
      </>
    </box>
  )
}
