import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

export const modes = [
  'on-context-tag',
  'agent-message',
  'every-turn',
  'on-demand',
  'agentic-auto',
] as const
export type Mode = (typeof modes)[number]

const summaryRoute = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: z.string().min(1).optional(),
})

const state = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(modes).optional(),
  batching: z.enum(['turn', 'agent-message']).optional(),
  summarizer: summaryRoute.nullable().optional(),
  skipped: z.array(z.number().int().nonnegative()).optional(),
  usage: z
    .object({
      inputTokens: z.number().nonnegative(),
      outputTokens: z.number().nonnegative(),
    })
    .optional(),
})

export type SessionSettings = z.infer<typeof state>

export const contextDomain = defineDomain({
  name: 'context_management',
  version: 1,
  layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  tables: { sessions: domainTable<string, SessionSettings>(state) },
})

export type ContextDomain = Domain<typeof contextDomain>
