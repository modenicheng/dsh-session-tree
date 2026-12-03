/**
 * `sessionTimeline` — the timeline projection unit over `ctx.sessionProjections`.
 *
 * The service registers one `ProjectionDefinition` whose fold turns, live
 * compactions, branch summaries and tool-result volume into a plain-JSON
 * state, and whose wire value is the ascending segment list the Client
 * timeline renders (FR-L3). It owns no subscriptions of its own: the
 * projection registry drives `apply` on every committed event and publishes
 * the `view` whenever the state reference changed.
 *
 * `estimateTokens` (default false) attaches a fixed chars/4 heuristic to each
 * turn segment; a real meter read stays out of the fold because `apply` must
 * stay synchronous and pure.
 */

import Schema from '@deepseek-ai/schemastery'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { SessionProjectionMap } from '@deepseek-ai/dsh-session-projection/types'

import {
  applyTimelineEvent,
  initialTimelineState,
  timelineViewOf,
  type TimelineEvent,
  type TimelineFoldOptions,
  type TimelineFoldState,
} from './fold.ts'
import { timelineStateSchema, timelineViewSchema } from './schema.ts'
import type { SessionTimelineView } from './types.ts'

export const name = 'session-tree-projection'

export interface Config {
  /**
   * Estimate each turn's tokens with the fixed chars/4 heuristic and publish
   * the number on the wire. Off by default: the numbers are approximations.
   */
  estimateTokens: boolean
}

export const Config: Schema<Config> = Schema.object({
  estimateTokens: Schema.boolean().default(false),
})

/** A registration-ready definition: a wire key's `wire` block is required. */
type WireProjectionDefinition<K extends keyof SessionProjectionMap, S> = Omit<
  ProjectionDefinition<K, S>,
  'wire'
> & {
  wire: NonNullable<ProjectionDefinition<K, S>['wire']>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionTreeProjection: SessionTreeProjectionService
  }
}

export class SessionTreeProjectionService extends Service {
  static inject = ['sessionProjections']
  /** Read by the Loader off the default-export class to validate the row's config. */
  static Config = Config

  private handle: ProjectionHandle<TimelineFoldState> | undefined

  constructor(
    ctx: Context,
    /** The row's validated configuration. */
    public readonly config: Config,
  ) {
    super(ctx, 'sessionTreeProjection')
  }

  /**
   * Cordis runs `[Service.init]` after construction and awaits it; this is
   * where the unit registers. The registration rides the row's own fiber, so
   * unloading the plugin releases it — no separate stop face is needed.
   * Callers that consume the timeline must only read it after this row's
   * fiber reached its ready state.
   */
  protected async [Service.init](): Promise<void> {
    const options: TimelineFoldOptions = { estimateTokens: this.config.estimateTokens }
    const definition: WireProjectionDefinition<'sessionTimeline', TimelineFoldState> = {
      key: 'sessionTimeline',
      stateSchema: timelineStateSchema,
      init: (_header: SessionHeader, _inheritedEventCount: number) => initialTimelineState(),
      apply: (state, event) => applyTimelineEvent(state, event as TimelineEvent),
      wire: {
        viewSchema: timelineViewSchema,
        view: (state) => timelineViewOf(state, options),
      },
      // 2: the fold reads a `user/message` event's blocks at `data.content`
      // (v1 looked under `data.message.content` and recorded no prompt). A
      // cached row from v1 is discarded on the mismatch and folded again.
      stateVersion: 2,
    }
    this.handle = await this.ctx.sessionProjections.register(definition)
  }

  /** The current client view for one live session, for host-side readers. */
  viewOf(state: TimelineFoldState): SessionTimelineView {
    return timelineViewOf(state, { estimateTokens: this.config.estimateTokens })
  }
}

export default SessionTreeProjectionService
