import * as Array from "effect/Array"

import { useHelpSections } from "@efftui/keymap/hooks.ts"
import type { HelpSection } from "@efftui/keymap/hooks.ts"
import type { HelpScroll } from "@efftui/keymap/register.ts"
import { TextAttributes } from "@opentui/core"

import { KeyRow, keyColumnWidth } from "./KeyRow.tsx"
import { SafeText } from "./SafeText.tsx"
import { frameTitle } from "./frame.ts"
import { useTheme } from "./use-theme.ts"

const borderRows = 2

const contentRows = (sections: ReadonlyArray<HelpSection>) =>
  Array.reduce(sections, sections.length - 1, (rows, section) => rows + 1 + section.rows.length)

const Section = ({ section, keyWidth }: { readonly section: HelpSection; readonly keyWidth: number }) => {
  const theme = useTheme()

  return (
    <box flexDirection="column" flexShrink={0}>
      <SafeText fg={theme.primary} attributes={TextAttributes.BOLD}>
        {section.category}
      </SafeText>
      {section.rows.map((row) => (
        <KeyRow key={row.label} keys={row.keys} label={row.label} keyWidth={keyWidth} />
      ))}
    </box>
  )
}

export const HelpPanel = ({ scrollRef }: { readonly scrollRef: HelpScroll }) => {
  const theme = useTheme()
  const sections = useHelpSections()
  const keyWidth = keyColumnWidth(sections.flatMap((section) => section.rows))

  return (
    <box
      position="absolute"
      top={0}
      left={0}
      right={0}
      bottom={1}
      zIndex={100}
      alignItems="center"
      justifyContent="center"
    >
      <box
        width={66}
        maxWidth="100%"
        height={contentRows(sections) + borderRows}
        maxHeight="100%"
        paddingX={1}
        border
        borderStyle="rounded"
        borderColor={theme.borderActive}
        title={frameTitle("Help")}
        titleColor={theme.borderActive}
        backgroundColor={theme.backgroundPanel}
      >
        <scrollbox ref={scrollRef} flexGrow={1} contentOptions={{ rowGap: 1 }}>
          {sections.map((section) => (
            <Section key={section.category} section={section} keyWidth={keyWidth} />
          ))}
        </scrollbox>
      </box>
    </box>
  )
}
