/**
 * The `sessionTree` Remote namespace, hand-written for the browser (ADR 0006).
 *
 * The Host owner is `@modenicheng/dsh-session-tree-fork`'s
 * `SessionTreeForkService`: a `TypertRemoteService` bound to the namespace
 * `sessionTree` whose six public methods each take ONE `request` object, with
 * `fork` taking a trailing `signal` the Gateway maps to the cancellation slot.
 * The wire contract (`ForkWireRequest`, `ForkResult`, …) is imported as types
 * from the Host packages; the zod schemas below are the Client's single
 * runtime validation and validate every field the UI reads.
 *
 * The spec is mounted with `ctx.remote.$mount(contribution)` in `apply`
 * (`src/client/index.tsx`); afterwards `ctx.remote.sessionTree.<method>` is
 * typed through the `declare module` merge below, following the same shape the
 * harness's generated `typert.remote-client.d.ts` artifacts use.
 */

import { z } from 'zod'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'
import type {
  RemoteResult,
  TypertClientRemote,
  TypertRemoteContribution,
  TypertRemoteInfo,
  TypertRemoteSpec,
} from '@deepseek-ai/dsh-typert-protocol/types'
import type { ForkResult, SessionTree, SessionTreeLabel } from '@modenicheng/dsh-session-tree/types'
import type {
  ForkDefaults,
  ForkWireRequest,
  SessionWireRequest,
  SetLabelWireRequest,
} from '@modenicheng/dsh-session-tree-fork'

/** npm package owning the Remote methods (this one). */
const PACKAGE = '@modenicheng/dsh-client-ui-session-tree'

/** Symbol prefix naming the wire contract's definition package. */
const SYMBOLS = '@modenicheng/dsh-session-tree/types'

// ------------------------------------------------------------------ schemas

const tailPolicySchema = z.enum(['summarize', 'discard'])

const reasonSchema = z.enum(['user-fork', 'user-rewind', 'agent-compact', 'unknown'])

const boundaryHintSchema = z.union([
  z.object({ kind: z.literal('redo-turn'), seq: z.number() }),
  z.object({ kind: z.literal('continue-at'), seq: z.number() }),
  z.object({ kind: z.literal('exact'), seq: z.number() }),
])

const summarizerSelectionSchema = z.union([
  z.object({ mode: z.literal('session') }),
  z.object({ mode: z.literal('fixed'), provider: z.string(), model: z.string() }),
])

/** Wire body of `sessionTree/fork`; `signal` travels beside it, not inside it. */
const forkWireRequestSchema = z
  .object({
    sessionId: z.string(),
    boundary: boundaryHintSchema.optional(),
    tail: tailPolicySchema.optional(),
    summarizer: summarizerSelectionSchema.optional(),
    reason: reasonSchema.optional(),
    label: z.string().optional(),
    instructions: z.string().optional(),
  })
  .loose()

/** Result of one branch request. */
const forkResultSchema = z
  .object({
    childSessionId: z.string(),
    atSeq: z.number(),
    tail: tailPolicySchema,
    summary: z
      .union([
        z.object({ status: z.literal('injected'), seq: z.number(), chars: z.number() }),
        z.object({ status: z.literal('empty') }),
        z.object({ status: z.literal('failed'), message: z.string() }),
        z.object({ status: z.literal('unavailable') }),
      ])
      .optional(),
    summarizer: summarizerSelectionSchema.optional(),
    fallback: z.boolean().optional(),
  })
  .loose()

/** One branch: a child session and the point in its parent it forked from. */
const sessionTreeNodeSchema = z
  .object({
    sessionId: z.string(),
    parentSessionId: z.string(),
    atSeq: z.number().optional(),
    reason: reasonSchema,
    createdAt: z.number(),
    orphan: z.boolean(),
    sourceRecorded: z.boolean(),
    atTurn: z.number().optional(),
  })
  .loose()

/** The subtree rooted at one session. */
const sessionTreeSchema = z
  .object({
    root: z.string(),
    nodes: z.array(sessionTreeNodeSchema),
    edges: z.array(
      z
        .object({
          parent: z.string(),
          child: z.string(),
          atSeq: z.number().optional(),
        })
        .loose(),
    ),
  })
  .loose()

/** A named bookmark bound to one position of one session. */
const sessionTreeLabelSchema = z
  .object({
    sessionId: z.string(),
    seq: z.number(),
    name: z.string(),
    createdAt: z.number(),
  })
  .loose()

/** Wire body of `sessionTree/lineage`, `labels`, `tree` and `defaults`. */
const sessionWireRequestSchema = z.object({ sessionId: z.string() })

/** Wire body of `sessionTree/setLabel`; `name` omitted clears the label. */
const setLabelWireRequestSchema = z.object({
  sessionId: z.string(),
  seq: z.number(),
  name: z.string().optional(),
})

/** What the dialog opens with. */
const forkDefaultsSchema = z
  .object({
    tailPolicy: z.union([tailPolicySchema, z.literal('ask')]),
    summarizer: summarizerSelectionSchema,
    candidates: z.array(
      z
        .object({
          provider: z.string(),
          model: z.string(),
          label: z.string().optional(),
          contextWindow: z.number().optional(),
        })
        .loose(),
    ),
  })
  .loose()

// --------------------------------------------------------------------- spec

/**
 * One strict codec pair: the ordinary codec stays open to fields the Client
 * does not read, the strict counterpart is what named-input parsing uses.
 */
function codecOf(create: () => z.ZodType, typeSymbol: string) {
  return {
    mode: 'strict',
    typeSymbol,
    create,
  } as const
}

function parameterOf(name: string, create: () => z.ZodType, typeSymbol: string) {
  return {
    name,
    source: 'json',
    codec: codecOf(create, typeSymbol),
    strictCodec: codecOf(create, typeSymbol),
  } as const
}

/**
 * The hand-written spec (ADR 0006). Endpoint keys are `<namespace>/<method>`
 * with the one-word namespace `sessionTree`; parameter names are the Host
 * controller's source parameter names, which the SRC parser reads as wire
 * fields.
 */
export const SESSION_TREE_REMOTE_SPEC = {
  package: PACKAGE,
  methods: {
    'sessionTree/fork': {
      service: 'sessionTreeFork',
      invocation: { kind: 'direct' },
      parameters: [
        parameterOf('request', () => forkWireRequestSchema, `${SYMBOLS}#ForkWireRequest`),
      ],
      /** The trailing `signal` argument; never a wire field. */
      cancellation: { parameter: 'signal' },
      result: codecOf(() => forkResultSchema, `${SYMBOLS}#ForkResult`),
    },
    'sessionTree/tree': {
      service: 'sessionTreeFork',
      invocation: { kind: 'direct' },
      parameters: [
        parameterOf('request', () => sessionWireRequestSchema, `${SYMBOLS}#SessionWireRequest`),
      ],
      result: codecOf(() => sessionTreeSchema, `${SYMBOLS}#SessionTree`),
    },
    'sessionTree/lineage': {
      service: 'sessionTreeFork',
      invocation: { kind: 'direct' },
      parameters: [
        parameterOf('request', () => sessionWireRequestSchema, `${SYMBOLS}#SessionWireRequest`),
      ],
      result: codecOf(() => z.array(z.string()), `${SYMBOLS}#SessionTreeSessionId[]`),
    },
    'sessionTree/labels': {
      service: 'sessionTreeFork',
      invocation: { kind: 'direct' },
      parameters: [
        parameterOf('request', () => sessionWireRequestSchema, `${SYMBOLS}#SessionWireRequest`),
      ],
      result: codecOf(() => z.array(sessionTreeLabelSchema), `${SYMBOLS}#SessionTreeLabel[]`),
    },
    'sessionTree/setLabel': {
      service: 'sessionTreeFork',
      invocation: { kind: 'direct' },
      parameters: [
        parameterOf('request', () => setLabelWireRequestSchema, `${SYMBOLS}#SetLabelWireRequest`),
      ],
      result: codecOf(() => z.unknown(), `${SYMBOLS}#void`),
    },
    'sessionTree/defaults': {
      service: 'sessionTreeFork',
      invocation: { kind: 'direct' },
      parameters: [
        parameterOf('request', () => sessionWireRequestSchema, `${SYMBOLS}#SessionWireRequest`),
      ],
      result: codecOf(() => forkDefaultsSchema, '@modenicheng/dsh-session-tree-fork#ForkDefaults'),
    },
  },
} satisfies TypertRemoteSpec

/** The lazy, mountable info built from the spec with the real zod runtime. */
export const SESSION_TREE_REMOTE_INFO: TypertRemoteInfo = createTypertRemoteInfo(
  SESSION_TREE_REMOTE_SPEC,
  z,
)

/** The contribution `apply` mounts with `ctx.remote.$mount`. */
export const SESSION_TREE_REMOTE_CONTRIBUTION: TypertRemoteContribution = SESSION_TREE_REMOTE_INFO

// ------------------------------------------------------------------- typing

/**
 * `sessionTree` in hex, the generated artifacts' interface-naming convention
 * (`TypertRemoteNamespace$` + hex of the namespace).
 */
interface TypertRemoteNamespace$73657373696f6e54726565 {
  /** Create one branch; the trailing `signal` is the cancellation slot. */
  fork(request: ForkWireRequest, signal?: AbortSignal): Promise<RemoteResult<ForkResult>>
  /** The subtree rooted at the request session's lineage root. */
  tree(request: SessionWireRequest): Promise<RemoteResult<SessionTree>>
  /** Root-first chain of ancestors, including the session itself. */
  lineage(request: SessionWireRequest): Promise<RemoteResult<readonly string[]>>
  /** The labels recorded on the request session. */
  labels(request: SessionWireRequest): Promise<RemoteResult<readonly SessionTreeLabel[]>>
  /** Set or clear one label. */
  setLabel(request: SetLabelWireRequest): Promise<RemoteResult<void>>
  /** What the dialog opens with. */
  defaults(request: SessionWireRequest): Promise<RemoteResult<ForkDefaults>>
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  /** Flat endpoint map entries; the generated artifacts use the same shape. */
  interface TypertRemoteMap {
    'sessionTree/fork': TypertRemoteNamespace$73657373696f6e54726565['fork']
    'sessionTree/tree': TypertRemoteNamespace$73657373696f6e54726565['tree']
    'sessionTree/lineage': TypertRemoteNamespace$73657373696f6e54726565['lineage']
    'sessionTree/labels': TypertRemoteNamespace$73657373696f6e54726565['labels']
    'sessionTree/setLabel': TypertRemoteNamespace$73657373696f6e54726565['setLabel']
    'sessionTree/defaults': TypertRemoteNamespace$73657373696f6e54726565['defaults']
  }
  /** The mounted namespace surface on `ctx.remote`. */
  interface TypertRemoteNamespaceMap {
    sessionTree: TypertRemoteNamespace$73657373696f6e54726565
  }
}

// -------------------------------------------------------------------- calls

/**
 * One Remote call's result, re-declared structurally so the UI can consume it
 * without importing the protocol package's error class.
 */
export type SessionTreeCall<T> = RemoteResult<T>

/** Unwrap a Remote result; the error branch becomes a thrown `Error`. */
export function unwrap<T>(result: RemoteResult<T>): T {
  if (result.ok) return result.value
  throw new Error(`${result.error.code}: ${result.error.message}`)
}

/** The typed facade the panel and dialog call. */
export interface SessionTreeApi {
  fork(request: ForkWireRequest, signal?: AbortSignal): Promise<ForkResult>
  tree(request: SessionWireRequest): Promise<SessionTree>
  lineage(request: SessionWireRequest): Promise<readonly string[]>
  labels(request: SessionWireRequest): Promise<readonly SessionTreeLabel[]>
  setLabel(request: SetLabelWireRequest): Promise<void>
  defaults(request: SessionWireRequest): Promise<ForkDefaults>
}

/**
 * Build the facade over a mounted Client Remote. Every method reads the
 * namespace the contribution installed and unwraps the `{ ok }` result.
 */
export function sessionTreeApi(remote: TypertClientRemote): SessionTreeApi {
  const namespace = remote.sessionTree
  return {
    fork: async (request, signal) => unwrap(await namespace.fork(request, signal)),
    tree: async (request) => unwrap(await namespace.tree(request)),
    lineage: async (request) => unwrap(await namespace.lineage(request)),
    labels: async (request) => unwrap(await namespace.labels(request)),
    setLabel: async (request) => unwrap(await namespace.setLabel(request)),
    defaults: async (request) => unwrap(await namespace.defaults(request)),
  }
}
