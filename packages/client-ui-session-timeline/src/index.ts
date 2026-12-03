/**
 * The Client package's Host process half.
 *
 * A Client plugin's package still loads on the Host: this module is what the
 * Loader executes there. It contributes nothing — the `sessionTimeline`
 * projection lives in `@modenicheng/dsh-session-tree-projection` and the
 * `sessionTree` Remote in `@modenicheng/dsh-session-tree-fork` — while the
 * browser module (`./client`) renders the timeline View and the header rewind
 * action.
 *
 * Keeping the export empty is deliberate: an activation on the Host must never
 * be a side effect of installing the UI.
 */

export const name = 'client-ui-session-timeline'

export function apply(): void {}
