/**
 * The `sessionTree` Remote face the timeline uses, guarded.
 *
 * The namespace itself is MOUNTED by `@modenicheng/dsh-client-ui-session-tree`'s
 * browser plugin (ADR 0006); this package only calls it — for labels, the
 * child-cut map, and the branch dialog the rewind buttons open. When the tree
 * panel plugin is absent the builder returns `undefined` and the UI hides the
 * label editor and the rewind buttons instead of failing.
 */

import { sessionTreeApi } from '@modenicheng/dsh-client-ui-session-tree/src/remote.ts'
import type { SessionTreeApi } from '@modenicheng/dsh-client-ui-session-tree/src/remote.ts'
import type { TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol/types'

/** The mounted `sessionTree` facade, or `undefined` when the namespace is absent. */
export function sessionTreeApiOf(remote: unknown): SessionTreeApi | undefined {
  if (
    typeof remote !== 'object' ||
    remote === null ||
    (remote as { sessionTree?: unknown }).sessionTree === undefined
  ) {
    return undefined
  }
  return sessionTreeApi(remote as TypertClientRemote)
}
