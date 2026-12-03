import { describe, expect, it } from 'vitest'

import { dictionaries, NS, type SessionTreeKey } from './locales.ts'

const KEYS: readonly SessionTreeKey[] = [
  'panel.title',
  'panel.loading',
  'panel.empty',
  'panel.refresh',
  'panel.orphan',
  'panel.reason.user-fork',
  'panel.reason.user-rewind',
  'panel.reason.agent-compact',
  'panel.reason.unknown',
  'dialog.title',
  'dialog.boundary',
  'dialog.redo',
  'dialog.continue',
  'dialog.tail',
  'dialog.summarize',
  'dialog.discard',
  'dialog.model',
  'dialog.modelSession',
  'dialog.confirm',
  'dialog.back',
  'dialog.cancel',
  'toast.branched',
  'toast.failed',
]

describe('dictionaries', () => {
  it('registers both baseline locales under one namespace', () => {
    expect(Object.keys(dictionaries).sort()).toEqual(['en', 'zh'])
    expect(NS).toBe('sessionTree')
  })

  it('covers every declared key with a non-empty string in both locales', () => {
    for (const locale of Object.values(dictionaries)) {
      for (const key of KEYS) {
        expect(typeof locale[key], `${NS}.${key}`).toBe('string')
        expect(locale[key]?.length ?? 0, `${NS}.${key}`).toBeGreaterThan(0)
      }
    }
  })
})
