import type { MountedPanes } from "./panes.ts"

/** Where the React shell shows the panes that `panes.ts` draws. Goes with that file. */
export const PanesSlot = ({ attach }: { readonly attach: MountedPanes["attach"] }) => (
  <box ref={attach} flexGrow={1} flexDirection="row" />
)
