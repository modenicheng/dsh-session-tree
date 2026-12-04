import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { toolPairingBalancedAfter } from '@deepseek-ai/dsh-compaction'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-token-meter'
import type {} from '@modenicheng/dsh-session-tree'

import { applyHandoff, handoffRange } from './handoff.ts'
import { contextUsage, eventContent, timeline } from './inspect.ts'
import { collectBatches, commitPrune, readOriginal, type Batching } from './prune.ts'
import { summarizeTools, type SummaryRoute } from './summarize.ts'
import {
  contextDomain,
  modes,
  type ContextDomain,
  type Mode,
  type SessionSettings,
} from './state.ts'

export const name = 'context-management'

interface Config {
  enabled: boolean
  pruneOn: Mode
  batching: Batching
  summarizer: SummaryRoute | null
  summaryMaxTokens: number
}

interface DeferredAction {
  step: number
  turn: number
  rootCallId: string
  handoff?: { target: SessionSeq | 'root'; summary: string; backup?: string }
  conflictingHandoffs?: boolean
}

interface PruneState {
  settings: SessionSettings
  skipped: Set<number>
  usage: { inputTokens: number; outputTokens: number }
  pruned: number
  failed: number
  running: boolean
}

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

const success = (text: string) => ({ kind: 'success' as const, text })
const failure = (text: string) => ({ kind: 'error' as const, text })
const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

function requireAgent(exec: ToolRunContext): Agent {
  if (exec.agent === undefined) throw new Error('This tool requires a live session.')
  return exec.agent
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    contextManagement: ContextManagement
  }
}

export class ContextManagement extends Service {
  static inject = ['commands', 'llm', 'sessions', 'sessionTree', 'tokenMeter', 'tools']

  static Config: Schema<Config> = Schema.object({
    enabled: Schema.boolean().default(true),
    pruneOn: Schema.union(modes).default('on-context-tag'),
    batching: Schema.union(['agent-message', 'turn'] as const).default('agent-message'),
    summarizer: Schema.union([
      Schema.const(null),
      Schema.object({
        provider: Schema.string().required(),
        model: Schema.string().required(),
        reasoningEffort: Schema.string(),
      }),
    ]).default(null),
    summaryMaxTokens: Schema.natural().min(1).default(4096),
  })

  private readonly actions = new WeakMap<Agent, DeferredAction>()
  private readonly states = new WeakMap<Session, PruneState>()
  private domain?: ContextDomain

  constructor(
    ctx: Context,
    readonly config: Config,
  ) {
    super(ctx, 'contextManagement')
    this.registerTools()
    this.registerCommands()
    ctx.on('agent/pre-step', async (payload, next) => this.prepareStep(payload, next), {
      prepend: true,
    })
    ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
      const mode = this.settings(this.state(agent.session)).mode
      if (mode === 'agent-message' || mode === 'every-turn') await this.flush(agent, signal)
    })
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.actions.delete(agent)
    })
  }

  protected async [Service.init](): Promise<void> {
    const storage = this.ctx.get('storageDomain')
    if (storage === undefined) return
    const domain = await storage.open(contextDomain)
    this.domain = domain
    this.ctx.effect(() => () => domain.close(), 'context-management storage')
  }

  private settings(state: PruneState) {
    return {
      enabled: state.settings.enabled ?? this.config.enabled,
      mode: state.settings.mode ?? this.config.pruneOn,
      batching: state.settings.batching ?? this.config.batching,
      summarizer:
        state.settings.summarizer === undefined
          ? (this.config.summarizer ?? null)
          : state.settings.summarizer,
    }
  }

  private state(session: Session): PruneState {
    let state = this.states.get(session)
    if (state === undefined) {
      const record = this.domain?.table('sessions').get(session.id)
      state = {
        settings: { ...record },
        skipped: new Set(record?.skipped),
        usage: { inputTokens: 0, outputTokens: 0, ...record?.usage },
        pruned: 0,
        failed: 0,
        running: false,
      }
      this.states.set(session, state)
    }
    return state
  }

  private async save(session: Session, state: PruneState): Promise<void> {
    try {
      await this.domain?.table('sessions').put(session.id, {
        ...state.settings,
        skipped: [...state.skipped],
        usage: { ...state.usage },
      })
    } catch (error) {
      this.ctx.logger.warn(
        'Could not save context settings for %s: %s',
        session.id,
        errorText(error),
      )
    }
  }

  async checkpoint(agent: Agent, label: string, target?: string): Promise<string> {
    const session = agent.session
    const active = [...session.surface.nodes]
    const boundary = session
      .snapshotEvents()
      .findLast((event) => event.type === 'step/start' || event.type === 'step/end')
    const eligible = (seq: SessionSeq) => {
      const event = session.eventAt(seq)
      if (event?.type === 'system/message') return false
      if (event?.type === 'assistant/message' || event?.type === 'tool/result') {
        if (boundary?.type === 'step/start' && event.seq > boundary.seq) return false
      }
      return toolPairingBalancedAfter(session, seq)
    }
    const seq =
      target === undefined ? active.findLast(eligible) : this.resolveTarget(session, target)
    if (seq === undefined || seq === 'root' || !eligible(seq)) {
      throw new Error('Choose a checkpoint at an active, complete message boundary.')
    }
    if (
      this.ctx.sessionTree
        .labels(session.id)
        .some((item) => item.name === label || item.seq === seq)
    ) {
      throw new Error('Use a unique checkpoint name and an unlabeled position.')
    }
    await this.ctx.sessionTree.setLabel(session.id, seq, label)
    return `Checkpoint ${label} at @${seq}.`
  }

  private resolveTarget(session: Session, target: string): SessionSeq | 'root' {
    if (target === 'root') return 'root'
    const label = this.ctx.sessionTree.labels(session.id).find((item) => item.name === target)
    const numeric = /^@?\d+$/.test(target) ? Number(target.replace(/^@/, '')) : NaN
    const seq = label?.seq ?? numeric
    if (!Number.isSafeInteger(seq) || seq < 0)
      throw new Error(`Unknown checkpoint or seq: ${target}`)
    const original = SessionSeq(seq)
    if (session.surface.nodes.includes(original)) return original
    for (const current of session.surface.nodes) {
      const event = session.eventAt(current)
      if (event?.type === 'tool/result' && event.sourceEventSeqs?.includes(original)) return current
    }
    throw new Error(`@${seq} is archived. Choose an active checkpoint or root.`)
  }

  private schedule(exec: ToolRunContext, handoff?: DeferredAction['handoff']): void {
    const agent = requireAgent(exec)
    exec.signal.throwIfAborted()
    const step = agent.session.snapshotEvents().findLast((event) => event.type === 'step/start')
    if (step === undefined) throw new Error('The tool call is outside an agent step.')
    const previous = this.actions.get(agent)
    if (previous?.handoff !== undefined && handoff !== undefined) {
      previous.conflictingHandoffs = true
      throw new Error('Call context_compact once per model step.')
    }
    if (previous?.handoff !== undefined) return
    this.actions.set(agent, { ...step.data, rootCallId: exec.rootCallId, handoff })
  }

  private async prepareStep(
    {
      agent,
      signal,
      turn,
      step,
      messages,
      modelSelection,
    }: {
      agent: Agent
      signal: AbortSignal
      turn: number
      step: number
      messages: readonly unknown[]
      modelSelection: SummaryRoute
    },
    next: () => Promise<PreStepDecision>,
  ): Promise<PreStepDecision> {
    const action = this.actions.get(agent)
    this.actions.delete(agent)
    const { session } = agent
    const generation = session.surface.replaceGeneration
    let notice: string | undefined
    if (action?.turn === turn && action.step === step - 1 && !signal.aborted) {
      try {
        if (action.conflictingHandoffs) throw new Error('Call context_compact once per model step.')
        const results = session
          .snapshotEvents()
          .filter(
            (event): event is SessionEvent<'tool/result'> =>
              event.type === 'tool/result' &&
              event.surfaceOp === 'append' &&
              event.data.turn === turn &&
              event.data.step === action.step,
          )
        const root = results.find((event) => event.data.message.toolCallId === action.rootCallId)
        if (root !== undefined && root.data.message.isError !== true) {
          if (action.handoff === undefined) {
            await this.flush(agent, signal)
          } else {
            const checkBoundary = () => {
              signal.throwIfAborted()
              if (
                messages.length > 0 ||
                agent.inbox.nextTurn.length > 0 ||
                agent.inbox.nextStep.length > 0
              )
                throw new Error('New user input arrived.')
              if (session.surface.replaceGeneration !== generation)
                throw new Error('The active context changed before the handoff.')
            }
            checkBoundary()
            const range = handoffRange(session, action.handoff.target)
            const refs = results
              .filter((event) => range.includes(event.seq))
              .map((event) => `t${event.seq}`)
            const data = action.handoff
            const summary =
              refs.length > 0
                ? `${data.summary}\nCompleted step outputs can be recovered with context_tree_query: ${refs.join(', ')}.`
                : data.summary
            const backup = data.backup?.trim()
            const backupSeq = range[range.length - 1]!
            if (backup !== undefined) {
              if (
                this.ctx.sessionTree
                  .labels(session.id)
                  .some((label) => label.name === backup || label.seq === backupSeq)
              ) {
                throw new Error('The backup checkpoint needs a unique name and position.')
              }
              await this.ctx.sessionTree.setLabel(session.id, backupSeq, backup)
            }
            try {
              checkBoundary()
              applyHandoff(
                session,
                handoffRange(session, data.target),
                { ...modelSelection, summary, turn },
                this.ctx.tokenMeter.measure(session).nodes,
                (message) => this.ctx.tokenMeter.estimateMessage(message),
              )
            } catch (error) {
              if (
                backup !== undefined &&
                this.ctx.sessionTree.labelAt(session.id, backupSeq)?.name === backup
              )
                await this.ctx.sessionTree.setLabel(session.id, backupSeq, undefined)
              throw error
            }
          }
        } else if (action.handoff !== undefined) {
          throw new Error('The enclosing tool call did not finish successfully.')
        }
      } catch (error) {
        this.ctx.logger.warn('Context action failed: %s', errorText(error))
        notice = `Context action failed: ${errorText(error)} Continue with the current context.`
      }
    }
    if (this.settings(this.state(session)).mode === 'every-turn' && step > 1) {
      await this.flush(agent, signal)
    }
    const decision = await next()
    if (decision.kind === 'reject') return decision
    return {
      ...decision,
      ...(session.surface.replaceGeneration === generation
        ? {}
        : { startsRequestSeries: true as const }),
      ...(notice === undefined
        ? {}
        : {
            messages: [
              ...decision.messages,
              createUserMessage({
                source: { kind: 'user' },
                content: [{ type: 'text', text: notice }],
              }),
            ],
          }),
    }
  }

  async flush(agent: Agent, signal: AbortSignal): Promise<string> {
    const { session } = agent
    const state = this.state(session)
    const { enabled, batching, summarizer } = this.settings(state)
    if (!enabled) return 'Context pruning is off.'
    if (state.running) return 'A prune is already running.'
    const batches = collectBatches(session, batching, state.skipped)
    if (batches.length === 0) return 'No completed tool results are pending.'
    const route = summarizer ?? agent.model.current()
    if (route === undefined) return 'No summarizer model is selected.'
    state.running = true
    let pruned = 0
    let skipped = 0
    const errors: string[] = []
    try {
      for (const batch of batches) {
        if (signal.aborted) break
        try {
          const { text, usage } = await summarizeTools(
            this.ctx.llm,
            batch,
            route,
            this.config.summaryMaxTokens,
            signal,
          )
          if (usage !== undefined) {
            state.usage.inputTokens += usage.inputTokens
            state.usage.outputTokens += usage.outputTokens
          }
          if (!this.settings(state).enabled) break
          const accepted = commitPrune(session, batch, text, (message) =>
            this.ctx.tokenMeter.estimateMessage(message),
          )
          if (accepted) {
            pruned += batch.length
            state.pruned += batch.length
          } else {
            for (const { event } of batch) state.skipped.add(event.seq)
            skipped += batch.length
          }
        } catch (error) {
          if (signal.aborted) break
          errors.push(errorText(error))
          state.failed++
          this.ctx.logger.warn('Tool batch summary failed: %s', errorText(error))
          break
        }
      }
    } finally {
      await this.save(session, state)
      state.running = false
    }
    return `Pruned ${pruned} tool results. ${skipped} kept for size.${errors.length > 0 ? ` ${errors.join(' ')}` : ''}`
  }

  private registerTools(): void {
    const { ctx } = this
    ctx.effect(() => {
      const dispose = [
        ctx.tools.register(
          defineTool({
            name: 'context_checkpoint',
            description:
              'Anchor a meaningful milestone in this conversation. Use a unique name such as investigation-done. In checkpoint pruning mode this queues summarization of completed tool work.',
            parameters: { name: { type: 'string', required: true }, target: { type: 'string' } },
            output,
            execute: async (args, exec) => {
              const agent = requireAgent(exec)
              const result = await this.checkpoint(
                agent,
                String(args.name),
                args.target as string | undefined,
              )
              const { enabled, mode } = this.settings(this.state(agent.session))
              if (enabled && mode === 'on-context-tag') this.schedule(exec)
              return result
            },
          }),
        ),
        ctx.tools.register(
          defineTool({
            name: 'context_timeline',
            description:
              'Inspect recent user prompts, checkpoints and compactions. Use verbose to locate archived replies and tool outputs, or expandSeq to read a specific event.',
            parameters: {
              expandSeq: { type: 'integer' },
              limit: { type: 'integer', description: '1 to 100 entries.' },
              verbose: { type: 'boolean' },
            },
            output,
            isConcurrencySafe: () => true,
            execute: async (args, exec) => {
              const { session } = requireAgent(exec)
              if (typeof args.expandSeq === 'number') {
                const event = session.eventAt(SessionSeq(args.expandSeq))
                if (event === undefined) throw new Error('Unknown event seq.')
                return eventContent(event)
              }
              return timeline(
                session,
                ctx.sessionTree.labels(session.id),
                ctx.tokenMeter.measure(session),
                Math.min(100, Math.max(1, args.limit ?? 30)),
                args.verbose === true,
              )
            },
          }),
        ),
        ctx.tools.register(
          defineTool({
            name: 'context_compact',
            description:
              'Replace the active context after an earlier checkpoint with your handoff and continue in this session. Provide the current task, decisions, changes, verification, source references and next step. Use root for the entire conversation. Apply after sibling calls finish.',
            parameters: {
              target: { type: 'string', required: true },
              summary: { type: 'string', required: true },
              backupCheckpoint: { type: 'string' },
            },
            output,
            execute: async (args, exec) => {
              const { session } = requireAgent(exec)
              const summary = String(args.summary).trim()
              if (summary === '') throw new Error('Provide a handoff summary.')
              this.schedule(exec, {
                target: this.resolveTarget(session, String(args.target)),
                summary,
                backup: args.backupCheckpoint as string | undefined,
              })
              return 'Handoff queued for the next model request.'
            },
          }),
        ),
        ctx.tools.register(
          defineTool({
            name: 'context_tree_query',
            description:
              'Recover original tool outputs from this session by references such as t42.',
            parameters: {
              refs: {
                type: 'array',
                items: { type: 'string' },
                required: true,
              },
            },
            output,
            isConcurrencySafe: () => true,
            execute: async (args, exec) => {
              const { session } = requireAgent(exec)
              if (args.refs.length === 0 || args.refs.length > 20) {
                throw new Error('Provide 1 to 20 tool references.')
              }
              return args.refs.map((ref) => `${ref}\n${readOriginal(session, ref)}`).join('\n\n')
            },
          }),
        ),
        ctx.tools.register(
          defineTool({
            name: 'context_prune',
            description:
              'Summarize completed tool work at the next model boundary. Use at a meaningful task milestone.',
            parameters: {},
            output,
            execute: async (_args, exec) => {
              this.schedule(exec)
              return 'Tool-result pruning queued for the next model request.'
            },
          }),
          {
            when: ({ agent }) => {
              const { enabled, mode } = this.settings(this.state(agent.session))
              return enabled && mode === 'agentic-auto'
            },
          },
        ),
      ]
      return () => dispose.forEach((remove) => remove())
    }, 'context-management tools')
  }

  private registerCommands(): void {
    const { ctx } = this
    ctx.effect(() => {
      const disposeContext = ctx.commands.register({
        name: 'context',
        description: 'Inspect active model context usage and composition',
        input: { hint: 'timeline' },
        handler: ({ agent, rawInput }) => {
          const { session } = agent
          const meter = ctx.tokenMeter
          const measurement = meter.measure(session)
          if (rawInput.trim() === 'timeline')
            return success(
              timeline(session, ctx.sessionTree.labels(session.id), measurement, 30, false),
            )
          return success(
            contextUsage(session, measurement, meter.contextPressure(session).contextWindow),
          )
        },
      })
      const disposePruner = ctx.commands.register({
        name: 'pruner',
        description: 'Inspect, configure or flush context pruning',
        input: { hint: 'status | now | on | off | prune-on | batching | model | thinking | tree' },
        handler: async ({ agent, rawInput, signal }) => {
          const { session } = agent
          const state = this.state(session)
          const settings = this.settings(state)
          const summarizer = settings.summarizer
          const route =
            summarizer === null
              ? 'active model'
              : `${summarizer.provider}/${summarizer.model}${summarizer.reasoningEffort ? ` (${summarizer.reasoningEffort})` : ''}`
          const [command, argument] = rawInput.trim().split(/\s+/)
          switch (command) {
            case 'now':
              try {
                return success(
                  await agent.runMaintenance(async (maintenanceSignal) => {
                    const result = await this.flush(
                      agent,
                      AbortSignal.any([signal, maintenanceSignal]),
                    )
                    await ctx.sessions.flush(agent.session)
                    return result
                  }),
                )
              } catch (error) {
                return failure(errorText(error))
              }
            case 'on':
            case 'off':
              state.settings.enabled = command === 'on'
              await this.save(session, state)
              return success(`Context pruning ${command}.`)
            case 'prune-on':
              if (!modes.some((mode) => mode === argument))
                return failure(`Choose ${modes.join(', ')}.`)
              state.settings.mode = argument as Mode
              await this.save(session, state)
              return success(`Prune trigger: ${argument}.`)
            case 'batching':
              if (argument !== 'turn' && argument !== 'agent-message')
                return failure('Choose turn or agent-message.')
              state.settings.batching = argument
              await this.save(session, state)
              return success(`Batching: ${argument}.`)
            case 'model': {
              if (argument === undefined) return success(`Summarizer: ${route}.`)
              const separator = argument.indexOf('/')
              if (argument === 'default') state.settings.summarizer = null
              else if (separator > 0 && separator < argument.length - 1) {
                state.settings.summarizer = {
                  provider: argument.slice(0, separator),
                  model: argument.slice(separator + 1),
                }
              } else
                return failure('Use /pruner model <provider>/<model> or /pruner model default.')
              await this.save(session, state)
              return success(`Summarizer: ${argument}.`)
            }
            case 'thinking': {
              if (argument === undefined) return success(`Summarizer: ${route}.`)
              if (summarizer === null) return failure('Select a fixed summarizer model first.')
              const resolved = await ctx.llm.resolveModelInfo(
                summarizer.provider,
                summarizer.model,
                signal,
              )
              if (
                argument !== 'default' &&
                !resolved.reasoning?.efforts.some(({ id }) => id === argument)
              ) {
                return failure(`Reasoning effort ${argument} is unavailable for ${route}.`)
              }
              state.settings.summarizer = {
                provider: summarizer.provider,
                model: summarizer.model,
                ...(argument === 'default' ? {} : { reasoningEffort: argument }),
              }
              await this.save(session, state)
              return success(`Summarizer reasoning effort: ${argument}.`)
            }
            case 'tree':
              return success(
                agent.session
                  .snapshotEvents()
                  .filter((event) => event.type === 'tool/result' && event.surfaceOp !== 'append')
                  .flatMap((event) => {
                    const text = eventContent(event)
                    return text.startsWith('[Tool batch summary]') ? [text] : []
                  })
                  .join('\n\n') || 'No tool-batch summaries are recorded.',
              )
            case 'status':
            case 'stats':
            case '':
              return success(
                [
                  `Pruning ${settings.enabled ? 'on' : 'off'} (${settings.mode}, ${settings.batching}).`,
                  `Summarizer: ${route}.`,
                  `${collectBatches(session, settings.batching, state.skipped).length} pending batches. ${state.pruned} pruned results, ${state.failed} failed attempts in this runtime.`,
                  `Summarizer usage: ${state.usage.inputTokens} input tokens, ${state.usage.outputTokens} output tokens.`,
                ].join('\n'),
              )
            default:
              return failure(
                'Usage: /pruner status|now|on|off|prune-on <mode>|batching <mode>|model <route>|thinking <effort>|tree',
              )
          }
        },
      })
      return () => {
        disposePruner()
        disposeContext()
      }
    }, 'context-management commands')
  }
}

export default ContextManagement
