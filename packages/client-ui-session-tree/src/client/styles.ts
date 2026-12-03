import type { ReactNode } from 'react'

// React comes from the host module table at runtime, never from a package import
// (a bundled second React breaks hooks). The table installs `React` on the page
// before any Client module evaluates.
const React = window.React

/** The stylesheet as one string; kept out of the component for readability. */
export const PANEL_CSS = [
  '.stree-panel { display: flex; flex-direction: column; gap: 8px; padding: 8px; color: var(--dsw-alias-text-primary, inherit); }',
  '.stree-panel__title { margin: 0; font-size: 13px; font-weight: 600; color: var(--dsw-alias-text-secondary, inherit); }',
  '.stree-panel__hint { margin: 0; font-size: 12px; color: var(--dsw-alias-text-tertiary, inherit); }',
  '.stree-panel__error { margin: 0; font-size: 12px; color: var(--dsw-alias-danger-text, #c0392b); }',
  '.stree-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }',
  '.stree-row { display: flex; flex-direction: column; gap: 1px; padding: 4px 6px; border-radius: 6px; }',
  '.stree-row:hover { background: var(--dsw-alias-bg-hover, transparent); }',
  '.stree-row__id { font-size: 12px; font-family: var(--dsw-alias-font-mono, monospace); overflow: hidden; text-overflow: ellipsis; }',
  '.stree-row__meta { font-size: 11px; color: var(--dsw-alias-text-tertiary, inherit); }',
].join('\n')

/**
 * Panel styles, rendered as an element so unmounting removes them.
 * Only theme tokens: a renamed token degrades the look, never the rendering.
 */
export function panelStyles(): ReactNode {
  return React.createElement('style', null, PANEL_CSS)
}
