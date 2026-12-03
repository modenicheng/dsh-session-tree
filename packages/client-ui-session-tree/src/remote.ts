/**
 * The request shapes the Client sends to the Host.
 *
 * This is the only place the wire contract is written down on the Client side
 * (ADR 0004). The Client never imports the Host packages at runtime: the types
 * come from the definition package as `import type`, and every call goes through
 * the harness Remote service by namespace and method name.
 */

import type {
  ForkRequest,
  ForkResult,
  SessionTree,
  SessionTreeLabel,
  SummarizerCandidate,
  SummarizerSelection,
  TailPolicy,
} from '@modenicheng/dsh-session-tree/types'

/** Namespace the controller registers. */
export const SESSION_TREE_REMOTE = 'session.tree'

/** Methods of `session.tree.*`. */
export interface SessionTreeRemoteMethods {
  tree(sessionId: string): Promise<SessionTree>
  lineage(sessionId: string): Promise<readonly string[]>
  labels(sessionId: string): Promise<readonly SessionTreeLabel[]>
  setLabel(sessionId: string, seq: number, name?: string): Promise<void>
  fork(request: ForkRequest): Promise<ForkResult>
  defaults(): Promise<{
    readonly tailPolicy: TailPolicy | 'ask'
    readonly summarizer: SummarizerSelection
    readonly candidates: readonly SummarizerCandidate[]
  }>
}

/** The subset of the harness Remote service this plugin depends on. */
export interface RemoteClient {
  call<T>(namespace: string, method: string, ...args: unknown[]): Promise<T>
}

/** Typed access to the controller without importing it. */
export function sessionTreeApi(remote: RemoteClient): SessionTreeRemoteMethods {
  const call = <T>(method: string, ...args: unknown[]): Promise<T> =>
    remote.call<T>(SESSION_TREE_REMOTE, method, ...args)
  return {
    tree: (sessionId) => call('tree', sessionId),
    lineage: (sessionId) => call('lineage', sessionId),
    labels: (sessionId) => call('labels', sessionId),
    setLabel: (sessionId, seq, name) => call('setLabel', sessionId, seq, name),
    fork: (request) => call('fork', request),
    defaults: () => call('defaults'),
  }
}

/** Why a Remote call failed, as the Client renders it. */
export type RemoteFailure = { readonly ok: false; readonly code: string; readonly message: string }

/** Unwrap a Remote result that follows the `{ ok }` convention. */
export function unwrap<T>(value: T | RemoteFailure): T {
  if (isFailure(value)) throw new Error(`${value.code}: ${value.message}`)
  return value
}

function isFailure(value: unknown): value is RemoteFailure {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false
}
