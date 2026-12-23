import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { agentMeta, cacheLine, missText, rosterOf } from '../hooks/hud'
import { step, world } from './turn-world'

// O que mudou no Claude Code ate a 2.1.356: turn.start de subagentes, linhas expandidas, linha de espera,
// estado da sessao, cache do prompt e dados de cada agente.

const PANE = {
  plugin: 'neon-hud',
  component: 'Pane',
  requestId: 'neon-hud',
  surface: 'terminal',
  props: { title: 'NEON//HUD', isFocused: false, bodyColumns: 44, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const engine = (on: On) =>
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })

const call = (tool: string, input: unknown, id: string) => ({ tool_use_id: id, tool, input, isRunning: false, isErrored: false, isInterrupted: false })

test('o turno de um subagente nao mexe no turno principal', async ($, on) => {
  world(on)
  await $.turn.start({ turnId: 't1', text: 'oi' })
  await $.turn.complete({ turnId: 't1', reason: 'answer', text: '', durationMs: 7000 } as never)
  await $.turn.start({ turnId: 'a1', text: 'tarefa', agentId: 'agente' })
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /STANDBY/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /SENDING/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^last turn 7s/ })).toBeDefined()
  await ui.unmount()
})

test('um subagente que comeca no meio do turno nao troca a fase do principal', async ($, on) => {
  const w = world(on)
  await $.turn.start({ turnId: 't1', text: 'oi' })
  w.next([{ id: 'c1', name: 'Agent' }])
  await step($, 0)
  await $.turn.start({ turnId: 'a1', text: 'tarefa', agentId: 'agente' })
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /RUNNING/ })).toBeDefined()
  await ui.unmount()
})

for (const [tool, input, output] of [
  ['Edit', { file_path: '/tmp/a.ts' }, { structuredPatch: [{ oldStart: 1, newStart: 1, lines: ['-a', '+b'] }] }],
  ['Bash', { command: 'make' }, { stdout: 'a\nb\nc\nd\ne', stderr: '' }],
  ['Read', { file_path: '/tmp/a.ts' }, { file: { content: 'x' } }],
] as const) {
  test(`expandido (ctrl+o), ${tool} mostra a linha e o resultado do engine`, { options: { toolOutput: 'quiet' } }, async ($, on) => {
    engine(on)
    for (const isExpanded of [true, false]) {
      const row = await $.ui.mount({ plugin: 'neon-hud', surface: 'terminal', component: 'ToolUse', props: { ...call(tool, input, `x-${tool}`), isExpanded } })
      expect((await row.find({ type: 'Text', text: /^engine$/ })) !== undefined).toBe(isExpanded)
      const res = await $.ui.mount({ plugin: 'neon-hud', surface: 'terminal', component: 'ToolResult', props: { tool_use_id: `x-${tool}`, tool, output, isErrored: false, isExpanded } } as never)
      expect((await res.find({ type: 'Text', text: /^engine$/ })) !== undefined).toBe(isExpanded)
      await res.unmount()
      await row.unmount()
    }
  })
}

test('a linha que espera agentes em segundo plano fica com o engine', async ($, on) => {
  engine(on)
  const line = (extra: object) => $.ui.mount({ plugin: 'neon-hud', surface: 'terminal', component: 'TurnDuration', props: { word: 'Baked', durationMs: 5000, ...extra } } as never)
  for (const extra of [{ waitingFor: { agents: [{ id: 'a', agentType: 'Explore' }], workflows: 0 } }, { isExpanded: true }]) {
    const ui = await line(extra)
    expect(await ui.find({ type: 'Text', text: /^engine$/ })).toBeDefined()
    await ui.unmount()
  }
  const plain = await line({ isExpanded: false })
  expect(await plain.find({ type: 'Text', text: /Baked for/ })).toBeDefined()
  await plain.unmount()
})

test('rosterOf mostra todo agente ativo antes dos que terminaram', () => {
  const agents = [{ id: 'velho', status: 'running' }, ...Array.from({ length: 10 }, (_, i) => ({ id: `f${i}`, status: 'completed' }))]
  const { shown, active } = rosterOf(agents)
  expect(active).toBe(1)
  expect(shown[0]!.id).toBe('velho')
  expect(shown).toHaveLength(8)
  const many = rosterOf(Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, status: 'running' })))
  expect(many.active).toBe(12)
  expect(many.shown).toHaveLength(8)
})

test('agentMeta junta modelo, tokens e tempo, e some sem dados', () => {
  const base = { id: 'a', type: 'Explore', description: 'x', status: 'running' }
  expect(agentMeta({ ...base, model: 'claude-sonnet-5-6', tokens: 45_200, startedAt: 1_000 }, 121_000)).toBe('sonnet 45k 2m00s')
  expect(agentMeta({ ...base, status: 'completed', model: 'claude-haiku-5-5', tokens: 900, startedAt: 1_000 }, 121_000)).toBe('haiku 900')
  expect(agentMeta(base, 121_000)).toBe('')
})

test('cacheLine diz quanto falta ou quanto sera regravado', () => {
  const now = 1_000_000
  expect(cacheLine({ isWarm: true, ttl: '1h', expiresAt: now + 42 * 60_000, missCauses: [] }, now)).toEqual({ label: 'warm', color: '#3dff9a', note: '1h · expires in 42m' })
  expect(cacheLine({ isWarm: true, ttl: '5m', expiresAt: now + 30_000, missCauses: [] }, now).color).toBe('#ffcc33')
  // Lido quente, mas ja vencido na hora de desenhar.
  expect(cacheLine({ isWarm: true, ttl: '5m', expiresAt: now - 1, recacheTokens: 120_000, missCauses: [] }, now)).toEqual({ label: 'cold', color: '#ffcc33', note: '120k to recache' })
  expect(missText(['tools_changed', 'ttl_expired_5m'])).toBe('tools changed, ttl expired 5m')
})

// O painel inteiro, com o relogio do teste: o que o tick de 1,5 s le aparece desenhado.
const live = (on: On, state: object | undefined) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.store(on)
  on('config.list', () => ({ value: [] }) as never)
  on('session.start', () => ({ cwd: '/tmp' }))
  on('session.id', () => ({ value: 'live-test' }) as never)
  on('session.model', () => ({ value: 'claude-opus-5-6' }) as never)
  on('session.turns', () => ({ value: 3 }) as never)
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { window: 1_000_000, tokens: 10, percent: 1 },
      rateLimits: [],
      cost: { usd: 1 },
      promptCache: { isWarm: true, ttl: '1h', expiresAt: 1_000_000 + 40 * 60_000, lastMissCauses: ['tools_changed'] },
    },
  }) as never)
  on('agent.list', () => ({
    value: Array.from({ length: 7 }, (_, i) => ({ id: `a${i}`, type: 'Explore', description: 'uma descricao bem comprida para o painel', status: 'running', model: 'claude-sonnet-5-6', tokenCount: 45_000, startTime: 1_000_000 - 60_000 })),
  }) as never)
  if (state) on('session.info', () => ({ value: { transcriptPath: '', state } }) as never)
  return clock
}

const START = { cwd: '/tmp', surface: 'terminal', isInteractive: true } as const

test('o painel mostra a espera, o cache e os agentes com modelo e tokens', async ($, on) => {
  const clock = live(on, { status: 'waiting', waitingFor: 'permission prompt' })
  await $.session.start(START)
  await clock.advance(1500)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /NEEDS YOU/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^cache warm · 1h · expires in 40m$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^last miss: tools changed$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^7 active$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\+2 more active$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^sonnet 45k 1m\d\ds$/ })).toBeDefined()
  await ui.unmount()
})

test('um dialogo aberto pela propria pessoa nao vira NEEDS YOU', async ($, on) => {
  const clock = live(on, { status: 'waiting', waitingFor: 'dialog open' })
  await $.session.start(START)
  await clock.advance(1500)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /NEEDS YOU/ })).toBeUndefined()
  await ui.unmount()
})

test('num Claude Code sem session.info o painel continua atualizando', async ($, on) => {
  const clock = live(on, undefined)
  await $.session.start(START)
  await clock.advance(1500)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /^7 active$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /STANDBY/ })).toBeDefined()
  await ui.unmount()
})

test('SubagentHandback, a entrega de um subagente, nao entra na contagem', async ($, on) => {
  const w = world(on)
  w.next([{ id: 'c1', name: 'Read' }, { id: 'h1', name: 'SubagentHandback' }])
  await step($, 0)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /^1 calls$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Handback/ })).toBeUndefined()
  await ui.unmount()
})
