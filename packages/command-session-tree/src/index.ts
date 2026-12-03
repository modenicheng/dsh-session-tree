import { Service, type Context } from '@deepseek-ai/cordis'

import {
  parseCheckpoint,
  parseRewind,
  rewindBoundary,
  type Parse,
  type RewindRequest,
} from './parse.ts'

export const name = 'command-session-tree'

export interface ForkOutcome {
  readonly childSessionId: string
}

/** What the commands need from the rest of the bundle. */
export interface CommandSeams {
  /** Prompt positions of the session, oldest first. */
  promptPositions(sessionId: string): Promise<readonly { readonly turnStartSeq: number }[]>
  /** Create an edge by the same code path the UI uses. */
  fork(
    request: RewindRequest & { readonly sessionId: string; readonly atSeq: number },
  ): Promise<ForkOutcome>
  /** Set a label; `undefined` clears it. */
  label(sessionId: string, seq: number, name: string | undefined): Promise<void>
  /** The position `/checkpoint` uses when no seq is given. */
  checkpointPosition(sessionId: string): Promise<number | undefined>
  /** The label names of one session. */
  labelNames(sessionId: string): Promise<readonly string[]>
  /** Render the session's tree; `undefined` means "open the panel". */
  showTree(sessionId: string): string | undefined
  /** Navigate and refill the composer; the UI half of `/rewind`. */
  openChild(childSessionId: string, draft?: string): Promise<void>
}

export type CommandOutcome =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly text: string }

declare module '@deepseek-ai/cordis' {
  interface Context {
    commandSessionTree: CommandSessionTreeService
  }
}

export class CommandSessionTreeService extends Service {
  private readonly seams: CommandSeams

  constructor(ctx: Context, seams: CommandSeams) {
    super(ctx, 'commandSessionTree')
    this.seams = seams
  }

  async rewind(sessionId: string, rawInput: string): Promise<CommandOutcome> {
    const parsed = parseRewind(rawInput)
    if (!parsed.ok) return { ok: false, text: parsed.message }
    const positions = await this.seams.promptPositions(sessionId)
    if (positions.length === 0)
      return { ok: false, text: 'this session has no prompt to rewind to' }
    if (parsed.request.stepsBack > positions.length) {
      return {
        ok: false,
        text: `cannot rewind ${parsed.request.stepsBack} prompt(s): this session has ${positions.length}`,
      }
    }
    const atSeq = rewindBoundary(positions, parsed.request.stepsBack)
    if (atSeq === undefined) return { ok: false, text: 'nothing to cut at' }
    const child: ForkOutcome = await this.seams.fork({ ...parsed.request, sessionId, atSeq })
    await this.seams.openChild(child.childSessionId)
    return { ok: true, text: `branched into ${child.childSessionId} at seq ${atSeq}` }
  }

  async checkpoint(sessionId: string, rawInput: string): Promise<CommandOutcome> {
    const parsed: Parse<{ readonly name: string; readonly seq?: number }> =
      parseCheckpoint(rawInput)
    if (!parsed.ok) return { ok: false, text: parsed.message }
    const seq = parsed.request.seq ?? (await this.seams.checkpointPosition(sessionId))
    if (seq === undefined) return { ok: false, text: 'this session has no position to mark yet' }
    const names = await this.seams.labelNames(sessionId)
    if (names.includes(parsed.request.name)) {
      return {
        ok: false,
        text: `a checkpoint named ${JSON.stringify(parsed.request.name)} already exists`,
      }
    }
    await this.seams.label(sessionId, seq, parsed.request.name)
    return { ok: true, text: `checkpoint ${parsed.request.name} @ seq ${seq}` }
  }

  async tree(sessionId: string): Promise<CommandOutcome> {
    const text = this.seams.showTree(sessionId)
    if (text === undefined) return { ok: true, text: 'opening the session tree' }
    return { ok: true, text }
  }
}

export default CommandSessionTreeService
export * from './parse.ts'
