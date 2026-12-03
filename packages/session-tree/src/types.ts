/**
 * Public vocabulary of the session tree.
 *
 * Split from `./index.ts` so that Client packages and other consumers can
 * import these types without loading the Cordis service module. Never import a
 * Cordis or harness runtime value from this file: it must stay erasable.
 */

/** A harness session identity. Kept as `string` so this file needs no harness import. */
export type SessionTreeSessionId = string

/** An inclusive event sequence number in the parent session's log. */
export type SessionTreeSeq = number

/**
 * Why a branch exists. `unknown` covers an edge recovered from a header without
 * a stored record (for example after the storage domain was lost).
 */
export type ForkReason = 'user-fork' | 'user-rewind' | 'agent-compact' | 'unknown'

/**
 * What happens to the parent's events after the cut.
 * - `summarize` compresses them into one injected message on the child;
 * - `discard` starts the child with the inherited prefix only.
 */
export type TailPolicy = 'summarize' | 'discard'

/** Edge kinds the UI offers for an existing message. */
export type BoundaryHint =
  /** Cut immediately before the turn that contains the message. */
  | { kind: 'redo-turn'; seq: SessionTreeSeq }
  /** Cut immediately after the message. */
  | { kind: 'continue-at'; seq: SessionTreeSeq }
  /** Use `seq` verbatim as the boundary. */
  | { kind: 'exact'; seq: SessionTreeSeq }

/** Where a summarizer runs. `session` follows the source session's latest route. */
export type SummarizerSelection =
  | { mode: 'session' }
  | { mode: 'fixed'; provider: string; model: string }

/** One branch: a child session and the point in its parent it forked from. */
export interface SessionTreeNode {
  readonly sessionId: SessionTreeSessionId
  readonly parentSessionId: SessionTreeSessionId
  /** The parent's last inherited event seq, when known. */
  readonly atSeq?: SessionTreeSeq
  readonly reason: ForkReason
  /** Unix epoch milliseconds, copied from the child's header. */
  readonly createdAt: number
  /**
   * `true` when the parent can no longer be found; the child still works.
   */
  readonly orphan: boolean
  /**
   * `false` when the child carries a fork prefix but the header does not name
   * its parent (a fork made outside this plugin). Such a node is only visible
   * once someone records or recovers it.
   */
  readonly sourceRecorded: boolean
  /** Turn number of the parent that contains `atSeq`, when known. */
  readonly atTurn?: number
}

/** A named bookmark bound to one position of one session. */
export interface SessionTreeLabel {
  readonly sessionId: SessionTreeSessionId
  readonly seq: SessionTreeSeq
  readonly name: string
  readonly createdAt: number
}

/** The subtree rooted at one session. */
export interface SessionTree {
  readonly root: SessionTreeSessionId
  readonly nodes: readonly SessionTreeNode[]
  readonly edges: readonly {
    readonly parent: SessionTreeSessionId
    readonly child: SessionTreeSessionId
    readonly atSeq?: SessionTreeSeq
  }[]
}

/** One request to create a branch. */
export interface ForkRequest {
  /** The session to cut from. */
  readonly sessionId: SessionTreeSessionId
  /** Boundary to cut at; `undefined` means the parent's current last event. */
  readonly boundary?: BoundaryHint
  /** What to do with the parent's events after the cut. */
  readonly tail: TailPolicy
  /** Summarizer override for this branch only. */
  readonly summarizer?: SummarizerSelection
  readonly reason?: ForkReason
  /** Name the cut point in the parent. */
  readonly label?: string
  /** Extra instructions appended to the summarizer prompt. */
  readonly instructions?: string
  readonly signal?: AbortSignal
}

/** Result of one branch request. */
export interface ForkResult {
  readonly childSessionId: SessionTreeSessionId
  readonly atSeq: SessionTreeSeq
  readonly tail: TailPolicy
  /** How the summary ended, when `tail` was `summarize`. */
  readonly summary?:
    | { readonly status: 'injected'; readonly seq: SessionTreeSeq; readonly chars: number }
    | { readonly status: 'empty' }
    | { readonly status: 'failed'; readonly message: string }
    | { readonly status: 'unavailable' }
  /** The summarizer actually used (after any fallback). */
  readonly summarizer?: SummarizerSelection
  readonly fallback?: boolean
}

/** One row of the fork dialog's model picker. */
export interface SummarizerCandidate {
  readonly provider: string
  readonly model: string
  readonly label?: string
  readonly contextWindow?: number
}

/**
 * Everything the Host exposes to the Web Client, as plain methods and plain
 * data. The Client calls these by name through the harness Remote service; see
 * `docs/adr/0004-remote-contract.md`.
 */
export interface SessionTreeRemote {
  tree(sessionId: SessionTreeSessionId): Promise<SessionTree>
  lineage(sessionId: SessionTreeSessionId): Promise<readonly SessionTreeSessionId[]>
  labels(sessionId: SessionTreeSessionId): Promise<readonly SessionTreeLabel[]>
  setLabel(sessionId: SessionTreeSessionId, seq: SessionTreeSeq, name?: string): Promise<void>
  fork(request: ForkRequest): Promise<ForkResult>
  /** Defaults the fork dialog opens with. */
  defaults(sessionId: SessionTreeSessionId): Promise<{
    readonly tailPolicy: TailPolicy | 'ask'
    readonly summarizer: SummarizerSelection
    readonly candidates: readonly SummarizerCandidate[]
  }>
}
