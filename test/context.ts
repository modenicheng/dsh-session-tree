/**
 * A minimal Cordis context for unit tests.
 *
 * `new Context()` is the framework's root context; it needs no harness runtime.
 * Tests use it instead of a hand-written object so that any Cordis internal the
 * code relies on (for example `ctx.reflect.provide`) fails here, not in a
 * profile. Passing `record` keeps every emitted event for assertions.
 */
import { Context } from '@deepseek-ai/cordis'

export interface RecordedEvent {
  readonly type: string
  readonly args: readonly unknown[]
}

export interface TestContext {
  readonly ctx: Context
  readonly events: readonly RecordedEvent[]
}

export function createTestContext(options: { record?: boolean } = {}): TestContext {
  const ctx = new Context()
  const events: RecordedEvent[] = []
  if (options.record === true) {
    const emit = ctx.events.emit.bind(ctx.events)
    ctx.events.emit = ((type: string, ...args: unknown[]) => {
      events.push({ type, args })
      return emit(type, ...args)
    }) as typeof ctx.events.emit
  }
  return { ctx, events }
}
