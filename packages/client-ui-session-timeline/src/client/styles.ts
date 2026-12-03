/**
 * Inline styles shared by the timeline View and the header rewind action; the
 * plugin ships no stylesheet of its own.
 */

import type { CSSProperties } from 'react'

export const styles = {
  root: { display: 'flex', flexDirection: 'column', gap: 8, padding: 12 } satisfies CSSProperties,
  toolbar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  } satisfies CSSProperties,
  title: { margin: 0, fontSize: 14 } satisfies CSSProperties,
  hint: { opacity: 0.7, margin: 0 } satisfies CSSProperties,
  error: { color: '#b00', margin: 0 } satisfies CSSProperties,
  button: {
    border: '1px solid currentColor',
    background: 'transparent',
    color: 'inherit',
    borderRadius: 6,
    padding: '2px 8px',
    cursor: 'pointer',
  } satisfies CSSProperties,
  buttonDisabled: {
    border: '1px solid currentColor',
    background: 'transparent',
    color: 'inherit',
    opacity: 0.45,
    borderRadius: 6,
    padding: '2px 8px',
    cursor: 'not-allowed',
  } satisfies CSSProperties,
  turn: {
    border: '1px solid color-mix(in srgb, currentColor 15%, transparent)',
    borderRadius: 8,
    padding: 8,
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  } satisfies CSSProperties,
  turnHead: { display: 'flex', alignItems: 'center', gap: 8 } satisfies CSSProperties,
  turnMeta: { opacity: 0.7, fontSize: 12 } satisfies CSSProperties,
  prompt: {
    opacity: 0.85,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  } satisfies CSSProperties,
  marker: { opacity: 0.8, padding: '4px 8px' } satisfies CSSProperties,
  labelChip: { display: 'flex', alignItems: 'center', gap: 6 } satisfies CSSProperties,
  chipButton: {
    border: 'none',
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    padding: 0,
  } satisfies CSSProperties,
  labelEditor: { display: 'flex', gap: 6, alignItems: 'center' } satisfies CSSProperties,
  input: {
    border: '1px solid currentColor',
    background: 'transparent',
    color: 'inherit',
    borderRadius: 6,
    padding: '2px 6px',
  } satisfies CSSProperties,
}
