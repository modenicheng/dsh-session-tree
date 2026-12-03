import type { ReactNode } from 'react'

/**
 * The stylesheet as one string; kept out of the component for readability.
 * Only `--dsw-alias-*` theme tokens: a renamed token degrades the look, never
 * the rendering. Class names carry the `stree-` prefix so they cannot collide
 * with host styles.
 */
export const PANEL_CSS = [
  '.stree-panel { display: flex; flex-direction: column; gap: 8px; padding: 8px; color: var(--dsw-alias-text-primary, inherit); }',
  '.stree-panel__title { margin: 0; font-size: 13px; font-weight: 600; color: var(--dsw-alias-text-secondary, inherit); }',
  '.stree-panel__hint { margin: 0; font-size: 12px; color: var(--dsw-alias-text-tertiary, inherit); }',
  '.stree-panel__error { margin: 0; font-size: 12px; color: var(--dsw-alias-danger-text, #c0392b); }',
  '.stree-panel__toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }',
  '.stree-button { border: 1px solid var(--dsw-alias-border-subtle, transparent); background: transparent; color: inherit; border-radius: 6px; padding: 2px 8px; font-size: 12px; cursor: pointer; }',
  '.stree-button:hover { background: var(--dsw-alias-bg-hover, transparent); }',
  '.stree-button:disabled { opacity: 0.5; cursor: default; }',
  '.stree-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }',
  '.stree-row { display: flex; align-items: center; gap: 6px; padding: 4px 6px; border-radius: 6px; }',
  '.stree-row[data-current="true"] { background: var(--dsw-alias-bg-selected, var(--dsw-alias-bg-hover, transparent)); }',
  '.stree-row__main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; background: transparent; border: 0; color: inherit; text-align: left; cursor: pointer; padding: 0; }',
  '.stree-row__id { font-size: 12px; font-family: var(--dsw-alias-font-mono, monospace); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
  '.stree-row__meta { font-size: 11px; color: var(--dsw-alias-text-tertiary, inherit); }',
  '.stree-dialog { position: fixed; inset: 0; z-index: 40; display: grid; place-items: center; background: color-mix(in srgb, black 40%, transparent); }',
  '.stree-dialog__card { display: flex; flex-direction: column; gap: 10px; min-width: 260px; max-width: 420px; max-height: 80vh; overflow: auto; padding: 14px; border-radius: 10px; background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-primary, canvas)); color: var(--dsw-alias-text-primary, inherit); box-shadow: 0 8px 30px rgba(0, 0, 0, 0.25); }',
  '.stree-dialog__title { margin: 0; font-size: 13px; font-weight: 600; }',
  '.stree-dialog__question { margin: 0; font-size: 12px; color: var(--dsw-alias-text-secondary, inherit); }',
  '.stree-dialog__actions { display: flex; justify-content: flex-end; gap: 6px; }',
  '.stree-option { display: flex; align-items: flex-start; gap: 8px; padding: 6px; border-radius: 6px; font-size: 12px; cursor: pointer; }',
  '.stree-option:hover { background: var(--dsw-alias-bg-hover, transparent); }',
  '.stree-option__text { display: flex; flex-direction: column; gap: 2px; }',
  '.stree-status { margin: 0; font-size: 12px; color: var(--dsw-alias-text-tertiary, inherit); }',
  '.stree-status[role="alert"] { color: var(--dsw-alias-danger-text, #c0392b); }',
].join('\n')

/**
 * Panel styles, rendered as an element so unmounting removes them.
 *
 * React is a parameter, not a `window.React` read: the caller passes the
 * module-table's React (the factory's `require('react')` result).
 */
export function panelStyles(React: typeof import('react')): ReactNode {
  return React.createElement('style', null, PANEL_CSS)
}
