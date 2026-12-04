import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'

export async function runContextProbe(ctx, requireFromDsh) {
  const load = (name) =>
    import(pathToFileURL(requireFromDsh.resolve(`@deepseek-ai/dsh-${name}`)).href)
  const { LlmAdapter, LlmError, CONTEXT_WINDOW_EXCEEDED_CODE, ToolCallId, createUserMessage } =
    await load('llm')
  const { SessionId } = await load('session')
  const { defineTool } = await load('tools')
  const llm = ctx.get('llm')
  const agents = ctx.get('agents')
  const provider = 'context-probe'
  const model = 'scripted'
  const original = 'probe original result. '.repeat(700)
  const shortOutput = 'Short result.'
  let attempt = 0
  let summaries = 0
  const requests = []

  class ScriptedAdapter extends LlmAdapter {
    async resolveModel() {
      return { provider, id: model, name: model, context: { contextWindow: 240_000 } }
    }

    async *stream(options) {
      let block
      if (options.system?.startsWith('Summarize completed tool work')) {
        summaries++
        block = { type: 'text', text: 'The probe read returned a long canned result.' }
      } else {
        requests.push(options.messages)
        switch (attempt++) {
          case 0:
            block = call('context_probe_read', {})
            break
          case 1:
            block = call('context_checkpoint', { name: 'probe-done' })
            break
          case 2:
            block = call('context_compact', {
              target: 'root',
              summary:
                'The probe read and checkpoint are complete. Reply that the session continued.',
            })
            break
          case 4:
            block = call('context_probe_read', { short: true })
            break
          default:
            block = { type: 'text', text: 'The session continued.' }
        }
      }
      yield { type: 'block-start', index: 0, blockType: block.type }
      if (block.type === 'text') yield { type: 'text-delta', index: 0, text: block.text }
      yield { type: 'block-end', index: 0, block }
      if (options.system?.startsWith('Summarize completed tool work')) {
        yield { type: 'usage', usage: { inputTokens: 123, outputTokens: 9 } }
      }
      yield { type: 'finish', reason: { kind: block.type === 'tool-call' ? 'tool-calls' : 'stop' } }
    }
  }

  function call(name, args) {
    return {
      type: 'tool-call',
      id: ToolCallId(randomUUID()),
      name,
      arguments: JSON.stringify(args),
    }
  }

  const disposeAdapter = llm.registerAdapter([provider], new ScriptedAdapter())
  const sessionId = SessionId(randomUUID())
  const handle = await agents.create({
    sessionId,
    meta: { cwd: process.cwd(), agentPreset: 'standard' },
    agentOptions: { provider, model, maxTokens: 1024 },
    setup: async (agentCtx) => {
      await ctx.agentPresets.mount(agentCtx, 'standard')
      agentCtx.get('tools').register(
        defineTool({
          name: 'context_probe_read',
          description: 'Emit a canned read result for integration verification.',
          parameters: { short: { type: 'boolean' } },
          output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
          },
          execute: async ({ short }) => (short ? shortOutput : original),
        }),
      )
    },
  })
  const { agent } = handle
  agent.followup(
    createUserMessage({
      source: { kind: 'user' },
      content: [
        { type: 'text', text: `Probe uncompressed history. ${'Historical details. '.repeat(500)}` },
      ],
    }),
  )
  await agent.whenIdle()
  const events = agent.session.snapshotEvents()
  assert.equal(requests.length, 4, JSON.stringify(events.at(-1)))
  assert.equal(summaries, 1)
  assert.ok(JSON.stringify(requests[1]).includes(original))
  assert.ok(!JSON.stringify(requests[2]).includes(original))
  assert.ok(JSON.stringify(requests[2]).includes('The probe read returned a long canned result.'))
  assert.ok(JSON.stringify(requests[3]).includes('<context-handoff>'))
  assert.ok(!JSON.stringify(requests[3]).includes('Probe uncompressed history.'))
  assert.ok(
    events.some(
      (event) =>
        event.type === 'tool/result' &&
        JSON.stringify(event.data.message.content).includes(original),
    ),
  )
  assert.equal(agent.id, sessionId)
  const command = async (agent, line) => {
    const result = await ctx.commands.execute(agent, line, [], new AbortController().signal)
    assert.equal(result?.result.kind, 'success', JSON.stringify(result))
    return result.result.text
  }
  await command(agent, '/pruner prune-on on-demand')
  await command(agent, '/pruner batching turn')
  agent.followup(
    createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'Produce a short tool result.' }],
    }),
  )
  await agent.whenIdle()
  assert.match(await command(agent, '/pruner now'), /0 tool results\. 1 kept for size/)
  assert.ok(JSON.stringify(agent.session.deriveMessages()).includes(shortOutput))
  await handle.dispose()
  const resumed = await agents.resume({ resumeSessionId: sessionId })
  try {
    const status = await command(resumed.agent, '/pruner status')
    assert.match(status, /Pruning on \(on-demand, turn\)/)
    assert.match(status, /246 input tokens, 18 output tokens/)
    assert.match(await command(resumed.agent, '/pruner now'), /No completed tool results/)
    assert.match(await command(resumed.agent, '/context timeline'), /compacted \d+ nodes/)
    assert.ok(JSON.stringify(resumed.agent.session.deriveMessages()).includes('<context-handoff>'))
    assert.equal(summaries, 2)
  } finally {
    await resumed.dispose()
    disposeAdapter()
  }

  for (const scenario of ['success', 'duplicate', 'script-error', 'oversized', 'new-input']) {
    const ptcProvider = `${provider}-ptc-${scenario}`
    const prompt = `PTC original prompt. ${'History. '.repeat(1500)}`
    const summary = scenario === 'oversized' ? `('Oversized. '.repeat(4000))` : `'PTC checkpoint.'`
    const handoff = `await tools.context_compact({ target: 'root', summary: ${summary}, backupCheckpoint: 'before-handoff' });`
    const tail =
      scenario === 'duplicate'
        ? `try { ${handoff} } catch {} return 'PTC finished';`
        : scenario === 'script-error'
          ? `throw new Error('PTC interrupted');`
          : `return 'PTC finished';`
    const requests = []
    class PtcAdapter extends LlmAdapter {
      async resolveModel() {
        return {
          provider: ptcProvider,
          id: model,
          name: model,
          context: { contextWindow: 240_000 },
        }
      }

      async *stream(options) {
        requests.push(JSON.stringify(options.messages))
        const block =
          requests.length === 1
            ? call('run_code', {
                code: `${handoff}\n${tail}`,
                description: 'Probe context handoff',
              })
            : { type: 'text', text: 'Continued.' }
        yield { type: 'block-start', index: 0, blockType: block.type }
        if (block.type === 'text') yield { type: 'text-delta', index: 0, text: block.text }
        yield { type: 'block-end', index: 0, block }
        yield {
          type: 'finish',
          reason: { kind: block.type === 'tool-call' ? 'tool-calls' : 'stop' },
        }
      }
    }
    const registration = llm.registerAdapter([ptcProvider], new PtcAdapter())
    const id = SessionId(randomUUID())
    const handle = await agents.create({
      sessionId: id,
      meta: { cwd: process.cwd(), agentPreset: 'ptc' },
      agentOptions: { provider: ptcProvider, model, maxTokens: 1024 },
      setup: async (agentCtx) => {
        await ctx.agentPresets.mount(agentCtx, 'ptc')
      },
    })
    const disposeListener = ctx.on('session-tree/labelled', ({ sessionId, name }) => {
      if (scenario === 'new-input' && sessionId === id && name === 'before-handoff') {
        handle.agent.followup(
          createUserMessage({
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'Fresh input during the backup.' }],
          }),
        )
      }
    })
    try {
      handle.agent.followup(
        createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: prompt }] }),
      )
      await handle.agent.whenIdle()
      assert.equal(requests.length, scenario === 'new-input' ? 3 : 2, scenario)
      const events = handle.agent.session.snapshotEvents()
      const checkpoint = ctx.sessionTree.labels(id).find(({ name }) => name === 'before-handoff')
      if (scenario === 'success') {
        assert.ok(requests[1].includes('<context-handoff>'), requests[1].slice(-1000))
        assert.ok(!requests[1].includes(prompt))
        assert.match(events[checkpoint?.seq]?.data.message.content[0].text, /PTC finished/)
      } else {
        assert.ok(requests[1].includes(prompt))
        assert.ok(requests[1].includes('Context action failed'), requests[1].slice(-1000))
        assert.equal(checkpoint, undefined)
        assert.ok(!events.some((event) => event.type === 'compaction/start'))
        if (scenario === 'new-input')
          assert.ok(requests[2].includes('Fresh input during the backup.'))
      }
    } finally {
      disposeListener()
      await handle.dispose()
      registration()
    }
  }

  for (const trigger of ['pressure', 'overflow']) {
    const routedProvider = `${provider}-${trigger}`
    const pressure = trigger === 'pressure'
    const historical = 'archived prompt detail. '.repeat(6500)
    const retainedReply = 'Retain earlier reply detail. '.repeat(3400)
    const recent = 'Keep this prompt.'
    const requests = []
    let compactRequests = 0
    class CompactionAdapter extends LlmAdapter {
      async resolveModel() {
        return {
          provider: routedProvider,
          id: model,
          name: model,
          context: { contextWindow: pressure ? 115_000 : 240_000 },
        }
      }

      async *stream(options) {
        let text
        if (options.purpose === 'compaction') {
          compactRequests++
          assert.ok(JSON.stringify(options.messages).includes(historical))
          text = 'The earlier prompt has been summarized.'
        } else {
          requests.push(JSON.stringify(options.messages))
          if (!pressure && requests.length === 2) {
            throw new LlmError('Scripted context overflow', CONTEXT_WINDOW_EXCEEDED_CODE)
          }
          text = pressure && requests.length === 1 ? retainedReply : 'Continued.'
        }
        const block = { type: 'text', text }
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
    const registration = llm.registerAdapter([routedProvider], new CompactionAdapter())
    const id = SessionId(randomUUID())
    const handle = await agents.create({
      sessionId: id,
      meta: { cwd: process.cwd(), agentPreset: 'standard' },
      agentOptions: { provider: routedProvider, model, maxTokens: 1024 },
      setup: async (agentCtx) => {
        await ctx.agentPresets.mount(agentCtx, 'standard')
      },
    })
    try {
      for (const text of [historical, recent]) {
        handle.agent.followup(
          createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }),
        )
        await handle.agent.whenIdle()
      }
      const events = handle.agent.session.snapshotEvents()
      assert.equal(compactRequests, 1, `${trigger}: ${JSON.stringify(events.slice(-3))}`)
      assert.equal(requests.length, pressure ? 2 : 3, trigger)
      assert.ok(requests[0].includes(historical), trigger)
      if (!pressure) assert.ok(requests[1].includes(historical), trigger)
      assert.ok(requests.at(-1).includes('<compacted-summary>'), trigger)
      assert.ok(!requests.at(-1).includes(historical), trigger)
      assert.ok(requests.at(-1).includes(recent), trigger)
      if (pressure) assert.ok(requests.at(-1).includes(retainedReply), trigger)
      assert.ok(
        events.some((event) => event.type === 'compaction/end'),
        trigger,
      )
      assert.equal(handle.agent.id, id)
    } finally {
      await handle.dispose()
      registration()
    }
  }
}
