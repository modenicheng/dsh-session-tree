/**
 * The browser copy namespace and dictionaries for the timeline View.
 *
 * `locale/en.json` and `locale/zh.json` are the source of truth; the harness
 * locale registry indexes flat dotted keys, so this module flattens them once
 * and registers under one namespace. The key union below mirrors the files —
 * the typed `register` call fails to compile when the files and this list
 * drift.
 */

import type { BuiltInLocaleId } from '@deepseek-ai/dsh-client-locale/client'
import type { LocaleDictOf } from '@deepseek-ai/dsh-client-ui-slots'
import enJson from '../../locale/en.json'
import zhJson from '../../locale/zh.json'

/** Namespace owned by this plugin. */
export const NS = 'sessionTimeline'

/** Every dictionary key of this namespace, as `section.key`. */
export type SessionTimelineKey =
  | 'view.title'
  | 'view.loading'
  | 'view.empty'
  | 'view.refresh'
  | 'view.noProjection'
  | 'view.noRemote'
  | 'view.turn.open'
  | 'view.turn.results'
  | 'view.turn.tokens'
  | 'view.turn.promptMissing'
  | 'view.rewind'
  | 'view.rewindDisabled.running'
  | 'view.rewindDisabled.branched'
  | 'view.rewindDisabled.noPrompt'
  | 'view.label.add'
  | 'view.label.placeHolder'
  | 'view.label.save'
  | 'view.label.cancel'
  | 'view.label.clear'
  | 'view.compaction'
  | 'view.branchSummary'
  | 'view.labelCount'
  | 'turn.menu'
  | 'turn.rewindSummarize'
  | 'turn.rewindDiscard'
  | 'turn.rewindDisabled.running'
  | 'turn.rewindDisabled.noPrompt'
  | 'turn.rewindDisabled.branched'
  | 'toast.labelSaved'
  | 'toast.labelFailed'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Session timeline View and per-turn rewind action copy. */
    sessionTimeline: SessionTimelineKey
  }
}

/** One locale's dictionary: every declared key resolved to a string. */
type Dict = LocaleDictOf<'sessionTimeline'>

/** Flatten the locale files' nested sections into the registry's dotted keys. */
function flatten(node: unknown, path: string, file: string): Record<string, string> {
  if (typeof node !== 'object' || node === null) {
    throw new Error(`client-ui-session-timeline: locale ${file} section "${path}" is not an object`)
  }
  const flat: Record<string, string> = {}
  for (const [key, value] of Object.entries(node)) {
    const dotted = path === '' ? key : `${path}.${key}`
    if (typeof value === 'string') {
      flat[dotted] = value
    } else {
      Object.assign(flat, flatten(value, dotted, file))
    }
  }
  return flat
}

const en = flatten(enJson, '', 'en.json') as Dict
const zh = flatten(zhJson, '', 'zh.json') as Dict

/**
 * Both baseline dictionaries, shaped the way the typed `locale.register`
 * overload reads them (the two required baseline ids plus the open set).
 */
export const dictionaries: Record<BuiltInLocaleId, Dict> & Record<string, Dict> = { en, zh }
