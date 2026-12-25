import type { MountedPanes } from "./panes.ts"

/** Where the React shell shows the panes that `panes.ts` draws. Goes with that file. */
export const PanesSlot = ({
  attach,
  visible,
}: {
  readonly attach: MountedPanes["attach"]
  readonly visible: boolean
}) => <box ref={attach} flexGrow={1} flexDirection="row" visible={visible} />
