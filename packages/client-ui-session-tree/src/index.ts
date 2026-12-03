/**
 * The Client's Host process half.
 *
 * A Client plugin's package still loads on the Host: this module is what the
 * Loader executes there. It contributes nothing — every Host capability lives in
 * `@modenicheng/dsh-session-tree-fork` — while the browser module
 * (`./client`) renders the panel, the breadcrumb and the branch dialog.
 *
 * Keeping the export empty is deliberate: an activation on the Host must never
 * be a side effect of installing the UI.
 */

export const name = 'client-ui-session-tree'

export function apply(): void {}
