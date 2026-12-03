/**
 * Human commands over the session tree: `/tree`, `/rewind`, `/checkpoint`.
 *
 * The plugin registers three definitions on the harness command registry
 * (`ctx.commands`) and answers each invocation from the two tree services:
 * `ctx.sessionTree` for structure and labels, `ctx.sessionTreeFork` for
 * branches. The dispatching UI renders the returned text; opening the tree
 * panel is the Client's own business and stays out of these handlers.
 *
 * Harness facts this file relies on (read from the installed
 * `@deepseek-ai/dsh-commands@0.2.2-rc.5` and `@deepseek-ai/dsh-agent`
 * declarations, not guessed):
 * - `CommandRuntime.register(definition)` returns the disposer that
 *   unregisters that definition;
 * - a handler receives one `CommandInvocation` (`agent`, `rawInput`,
 *   `signal`, …) and returns `{ kind: 'success', text? }` or
 *   `{ kind: 'error', text }`;
 * - `Agent.id` is the session id and `Agent.session` the live `Session`,
 *   whose `seq` is the next event's position (the last appended event is
 *   `session.seq - 1`).
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'

// Both packages merge `ctx.sessionTree` / `ctx.sessionTreeFork` onto the
// cordis Context; importing them (for their side-effect declarations) is what
// makes those properties type. This file must not redeclare them.
import '@modenicheng/dsh-session-tree'
import { isForkError } from '@modenicheng/dsh-session-tree-fork'
import type {
  BoundaryHint,
  ForkReason,
  ForkResult,
  SessionTree,
  SessionTreeNode,
  SummarizerSelection,
  TailPolicy,
} from '@modenicheng/dsh-session-tree/types'

import { TREE_USAGE, parseCheckpoint, parseRewind, rewindBoundary } from './parse.ts'

export const name = 'command-session-tree'

/**
 * Every user-visible string, collected for later localization. Template
 * members keep each interpolation explicit so a locale file can mirror them.
 */
const MESSAGES = {
  treeDescription: 'Show the branch tree of this conversation',
  rewindDescription: 'Branch a new session from an earlier prompt of this conversation',
  checkpointDescription: 'Mark a position of this conversation with a memorable name',
  rewindInputHint: '[n] [summarize|discard] [model <provider>/<model>]',
  checkpointInputHint: '<name> [seq]',
  treeHeader: (root: string): string => `session tree - root ${root}`,
  treeEmpty: 'no branches yet',
  rewindNoPrompts: 'this session has no prompt to rewind to',
  rewindTooFar: (stepsBack: number, count: number): string =>
    `cannot rewind ${String(stepsBack)} prompt(s): this session has ${String(count)}`,
  rewindTailAsk: 'the configured tail policy is "ask", so the abandoned tail was discarded',
  rewound: (
    childSessionId: string,
    atSeq: number,
    tail: TailPolicy,
    summaryStatus: string | undefined,
    configuredAsk: boolean,
  ): string => {
    const summary = `, summary ${summaryStatus ?? 'empty'}`
    const note = configuredAsk ? ` — ${MESSAGES.rewindTailAsk}` : ''
    return `branched into ${childSessionId} (cut at parent seq ${String(atSeq)}, tail ${tail}${summary})${note}`
  },
  checkpointNoPosition: 'this session has no appended event to mark yet',
  checkpointSet: (name: string, seq: number): string => `checkpoint ${name} @ seq ${String(seq)}`,
}

/** The command registry slice registration needs — the `ctx.commands` face. */
export interface CommandRegistry {
  register(definition: CommandDefinition): () => void
}

/**
 * The two tree services the commands act on, narrowed to the members they
 * use. Method syntax keeps parameters bivariant, so these ports accept the
 * fork service's evolving wire signatures (for example `defaults` gaining an
 * optional session request) without coupling this file to either shape.
 */
export interface CommandDeps {
  readonly sessionTree: {
    /** Root-first ancestor chain, including the session itself. */
    lineage(sessionId: string): readonly string[]
    /** The subtree rooted at `rootId`. */
    tree(rootId: string): SessionTree
    /** Set one label (`name`) on one position of one session. */
    setLabel(sessionId: string, seq: number, name: string | undefined): Promise<void>
  }
  readonly sessionTreeFork: {
    /** Create one branch and record its edge in the tree. */
    fork(
      request: {
        readonly sessionId: string
        readonly boundary?: BoundaryHint
        readonly tail: TailPolicy
        readonly summarizer?: SummarizerSelection
        readonly reason?: ForkReason
        readonly label?: string
      },
      signal?: AbortSignal,
    ): Promise<ForkResult>
    /** What the fork dialog opens with; only the tail policy is read here. */
    defaults(request: { readonly sessionId: string }): Promise<{
      readonly tailPolicy: TailPolicy | 'ask'
    }>
  }
}

/** One user prompt of the session log, as `/rewind` sees it. */
interface PromptPosition {
  readonly turnStartSeq: number
}

/**
 * The seq of every `user/message` event, oldest first — the positions
 * `/rewind` counts and cuts at. One prompt = one turn to redo.
 */
function promptPositions(
  events: readonly { readonly seq: number; readonly type: string }[],
): readonly PromptPosition[] {
  const prompts: PromptPosition[] = []
  for (const event of events) {
    if (event.type === 'user/message') prompts.push({ turnStartSeq: event.seq })
  }
  return prompts
}

/** One line of the plain-text tree, deepest-last via indentation. */
function treeNodeLine(node: SessionTreeNode, depth: number): string {
  const cut = node.atSeq === undefined ? '' : ` @ seq ${String(node.atSeq)}`
  const flags: string[] = []
  if (node.orphan) flags.push('orphan')
  if (!node.sourceRecorded) flags.push('unrecorded')
  const flagText = flags.length === 0 ? '' : ` [${flags.join(', ')}]`
  return `${'  '.repeat(depth + 1)}- ${node.sessionId} (${node.reason}${cut})${flagText}`
}

/** Render a subtree as plain text: the root first, then each branch by depth. */
function renderTree(tree: SessionTree): string {
  const byParent = new Map<string, SessionTreeNode[]>()
  for (const node of tree.nodes) {
    const siblings = byParent.get(node.parentSessionId)
    if (siblings === undefined) byParent.set(node.parentSessionId, [node])
    else siblings.push(node)
  }
  const lines: string[] = [MESSAGES.treeHeader(tree.root)]
  const walk = (parentId: string, depth: number): void => {
    for (const node of byParent.get(parentId) ?? []) {
      lines.push(treeNodeLine(node, depth))
      walk(node.sessionId, depth + 1)
    }
  }
  walk(tree.root, 0)
  if (tree.nodes.length === 0) lines.push(MESSAGES.treeEmpty)
  return lines.join('\n')
}

/** `/tree` — render the conversation's tree from its lineage root. */
function runTree(invocation: CommandInvocation, deps: CommandDeps): CommandResult {
  if (invocation.rawInput.trim() !== '') return { kind: 'error', text: TREE_USAGE }
  const sessionId = invocation.agent.id
  const [root] = deps.sessionTree.lineage(sessionId)
  const rendered = renderTree(deps.sessionTree.tree(root ?? sessionId))
  return { kind: 'success', text: rendered }
}

/** `/rewind [n] [summarize|discard] [model <provider>/<model>]` — branch from an earlier prompt. */
async function runRewind(invocation: CommandInvocation, deps: CommandDeps): Promise<CommandResult> {
  const parsed = parseRewind(invocation.rawInput)
  if (!parsed.ok) return { kind: 'error', text: parsed.message }
  const request = parsed.request

  // The live session is the log source here: the command already holds the
  // exact agent, and `snapshotEvents` is the log `Session.seq` counts. The
  // sync snapshot read is marked deprecated in dsh-session's notes (the async
  // alternative would need a `sessionQuery` injection this plugin
  // deliberately lacks), and is the smallest read that serves `/rewind`.
  const prompts = promptPositions(invocation.agent.session.snapshotEvents())
  if (prompts.length === 0) return { kind: 'error', text: MESSAGES.rewindNoPrompts }
  if (request.stepsBack > prompts.length) {
    return { kind: 'error', text: MESSAGES.rewindTooFar(request.stepsBack, prompts.length) }
  }

  // Explicit tail wins; otherwise the conversation's configured default,
  // with `ask` resolved to `discard` and said so in the outcome text.
  let tail = request.tail
  let configuredAsk = false
  if (tail === undefined) {
    const defaults = await deps.sessionTreeFork.defaults({ sessionId: invocation.agent.id })
    if (defaults.tailPolicy === 'ask') {
      configuredAsk = true
      tail = 'discard'
    } else {
      tail = defaults.tailPolicy
    }
  }
  const summarizer: SummarizerSelection | undefined =
    request.model === undefined ? undefined : { mode: 'fixed', ...request.model }

  // `redo-turn` names the turn by one of its positions; the fork flow finds
  // the `turn/start` before it — the same boundary arithmetic the UI uses.
  let boundary: BoundaryHint | undefined
  if (request.stepsBack > 0) {
    // The existing arithmetic doubles as the depth guard: `undefined` means
    // the cut would precede the first event, so there is nothing to redo.
    if (rewindBoundary(prompts, request.stepsBack) === undefined) {
      return { kind: 'error', text: MESSAGES.rewindNoPrompts }
    }
    const prompt = prompts[prompts.length - request.stepsBack]
    if (prompt === undefined) return { kind: 'error', text: MESSAGES.rewindNoPrompts }
    boundary = { kind: 'redo-turn', seq: prompt.turnStartSeq }
  }

  let outcome: ForkResult
  try {
    outcome = await deps.sessionTreeFork.fork(
      {
        sessionId: invocation.agent.id,
        ...(boundary === undefined ? {} : { boundary }),
        tail,
        ...(summarizer === undefined ? {} : { summarizer }),
        reason: 'user-rewind',
        ...(request.label === undefined ? {} : { label: request.label }),
      },
      invocation.signal,
    )
  } catch (error: unknown) {
    // Expected branch failures (boundary unavailable, source gone, …) are the
    // command's answer; anything else keeps propagating so the registry
    // settles it as a thrown handler, like every other command does.
    if (isForkError(error)) return { kind: 'error', text: error.message }
    throw error
  }
  return {
    kind: 'success',
    text: MESSAGES.rewound(
      outcome.childSessionId,
      outcome.atSeq,
      tail,
      outcome.summary?.status,
      configuredAsk,
    ),
  }
}

/** `/checkpoint <name> [seq]` — name one position of the conversation. */
async function runCheckpoint(
  invocation: CommandInvocation,
  deps: CommandDeps,
): Promise<CommandResult> {
  const parsed = parseCheckpoint(invocation.rawInput)
  if (!parsed.ok) return { kind: 'error', text: parsed.message }
  // Default: the last appended event (`Session.seq` is the NEXT position).
  const seq = parsed.request.seq ?? invocation.agent.session.seq - 1
  if (seq < 0) return { kind: 'error', text: MESSAGES.checkpointNoPosition }
  try {
    await deps.sessionTree.setLabel(invocation.agent.id, seq, parsed.request.name)
  } catch (error: unknown) {
    // Label validation (empty, too long, duplicate) is the command's answer.
    return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
  }
  return { kind: 'success', text: MESSAGES.checkpointSet(parsed.request.name, seq) }
}

/**
 * Register `/tree`, `/rewind` and `/checkpoint` inside one effect, so the
 * plugin's teardown unregisters exactly these three definitions. Kept as a
 * plain function over a narrow `ctx` face so tests can drive it without a
 * real cordis context.
 */
export function registerCommands(ctx: Context, deps: CommandDeps): void {
  ctx.effect(() => {
    const disposeTree = ctx.commands.register({
      name: 'tree',
      description: MESSAGES.treeDescription,
      handler: (invocation) => runTree(invocation, deps),
    })
    const disposeRewind = ctx.commands.register({
      name: 'rewind',
      description: MESSAGES.rewindDescription,
      input: { hint: MESSAGES.rewindInputHint },
      handler: (invocation) => runRewind(invocation, deps),
    })
    const disposeCheckpoint = ctx.commands.register({
      name: 'checkpoint',
      description: MESSAGES.checkpointDescription,
      input: { hint: MESSAGES.checkpointInputHint },
      handler: (invocation) => runCheckpoint(invocation, deps),
    })
    return () => {
      disposeTree()
      disposeRewind()
      disposeCheckpoint()
    }
  }, 'command-session-tree: /tree /rewind /checkpoint')
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    commandSessionTree: CommandSessionTreeService
  }
}

/**
 * Registers the session-tree commands for the composed profile. The tree
 * services are declared as injections so cordis starts them first; the
 * commands themselves are registered inside one effect-scoped registration.
 */
export class CommandSessionTreeService extends Service {
  static inject = ['commands', 'sessionTreeFork', 'sessionTree']

  constructor(ctx: Context) {
    super(ctx, 'commandSessionTree')
    registerCommands(ctx, {
      sessionTree: ctx.sessionTree,
      sessionTreeFork: ctx.sessionTreeFork,
    })
  }
}

export default CommandSessionTreeService
export * from './parse.ts'
