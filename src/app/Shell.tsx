import type { MountedPanes } from "./panes.ts"

/** The app as `panes.ts` draws it. */
export const Shell = ({ panes }: { readonly panes: MountedPanes }) => (
  <box ref={panes.attach} width="100%" height="100%" />
)
