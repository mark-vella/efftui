import * as Option from "effect/Option"

import { useWhichKeyMenu } from "@efftui/keymap/hooks.ts"
import type { WhichKeyMenu } from "@efftui/keymap/hooks.ts"

import { KeyRow, keyColumnWidth } from "./KeyRow.tsx"
import { frameTitle } from "./frame.ts"
import { useTheme } from "./use-theme.ts"

const MenuPanel = ({ menu }: { readonly menu: WhichKeyMenu }) => {
  const theme = useTheme()
  const keyWidth = keyColumnWidth(menu.entries)

  return (
    <box
      position="absolute"
      left={0}
      right={0}
      bottom={1}
      zIndex={100}
      flexDirection="column"
      paddingX={1}
      border
      borderStyle="rounded"
      borderColor={theme.borderActive}
      title={frameTitle(menu.pendingKeys)}
      titleColor={theme.accent}
      backgroundColor={theme.backgroundPanel}
    >
      {menu.entries.map((entry) => (
        <KeyRow
          key={entry.keys}
          keys={entry.keys}
          label={entry.label}
          keyWidth={keyWidth}
          opensMenu={entry.opensMenu}
        />
      ))}
    </box>
  )
}

export const WhichKey = () =>
  Option.match(useWhichKeyMenu(), {
    onNone: () => null,
    onSome: (menu) => <MenuPanel menu={menu} />,
  })
