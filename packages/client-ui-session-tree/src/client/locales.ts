/**
 * The plugin's copy namespace and dictionaries.
 *
 * `locale/en.json` and `locale/zh.json` are the source of truth; both carry the
 * same nested `{ panel, dialog, toast }` sections. The harness locale registry
 * indexes flat dotted keys, so this module flattens them once and registers
 * under one namespace. The key union below mirrors those files — the typed
 * `register` call fails to compile when the files and this list drift.
 */

import type { BuiltInLocaleId } from '@deepseek-ai/dsh-client-locale/client'
import type { LocaleDictOf } from '@deepseek-ai/dsh-client-ui-slots'
import enJson from '../../locale/en.json'
import zhJson from '../../locale/zh.json'

/** Namespace owned by this plugin. */
export const NS = 'sessionTree'

/** Every dictionary key of this namespace, as `section.key`. */
export type SessionTreeKey =
  | 'panel.title'
  | 'panel.loading'
  | 'panel.empty'
  | 'panel.refresh'
  | 'panel.orphan'
  | 'panel.reason.user-fork'
  | 'panel.reason.user-rewind'
  | 'panel.reason.agent-compact'
  | 'panel.reason.unknown'
  | 'dialog.title'
  | 'dialog.boundary'
  | 'dialog.redo'
  | 'dialog.continue'
  | 'dialog.tail'
  | 'dialog.summarize'
  | 'dialog.discard'
  | 'dialog.model'
  | 'dialog.modelSession'
  | 'dialog.confirm'
  | 'dialog.back'
  | 'dialog.cancel'
  | 'toast.branched'
  | 'toast.failed'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Session-tree panel, branch dialog and status copy. */
    sessionTree: SessionTreeKey
  }
}

/** One locale's dictionary: every declared key resolved to a string. */
type Dict = LocaleDictOf<'sessionTree'>

/** Flatten the locale files' nested sections into the registry's dotted keys. */
function flatten(node: unknown, path: string, file: string): Record<string, string> {
  if (typeof node !== 'object' || node === null) {
    throw new Error(`client-ui-session-tree: locale ${file} section "${path}" is not an object`)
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
