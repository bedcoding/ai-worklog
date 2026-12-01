import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DayDigest, DayStreamEvent } from '@shared/types'
import type { ClaudeRunOptions } from '../src/main/claude/run'

// claude를 실제로 부르지 않는다.
// 받는 곳이 있으면 조각을 흘린 뒤 답한다.
const plan = { retry: false, fail: false }
vi.mock('../src/main/claude/run', async (orig) => ({
  ...(await orig<typeof import('../src/main/claude/run')>()),
  runClaude: vi.fn(async (_prompt: string, opts: ClaudeRunOptions) => {
    if (plan.retry) opts.onStream?.({ kind: 'reset' })
    opts.onStream?.({ kind: 'thinking', text: '생각' })
    opts.onStream?.({ kind: 'delta', text: '{"headline": "결제 ' })
    opts.onStream?.({ kind: 'delta', text: '화면 개선"}' })
    if (plan.fail) throw new Error('claude 실행 실패')
    return {
      text: JSON.stringify({ headline: '결제 화면 개선', items: [], keywords: [] }),
      model: 'test-model'
    }
  })
}))
vi.mock('../src/main/claude/locate', () => ({
  locateClaude: async () => '/bin/claude',
  claudeDefaultModel: async () => null,
  claudeVersion: async () => 'test'
}))

const { initCache } = await import('../src/main/cache')
const { runClaude } = await import('../src/main/claude/run')
const { ensureDaySummary, setDayStreamListener } = await import('../src/main/pipeline/summarizer')

const DATE = '2026-08-03'

function digest(): DayDigest {
  return {
    date: DATE,
    projects: [
      {
        cwd: '/proj',
        name: 'proj',
        branches: ['main'],
        sessionCount: 1,
        promptCount: 2,
        toolCallCount: 0,
        tokens: { input: 0, output: 0 },
        prompts: [
          { hhmm: '10:00', text: 'p0' },
          { hhmm: '11:00', text: 'p1' }
        ]
      }
    ],
    totals: { sessionCount: 1, promptCount: 2, toolCallCount: 0, tokens: { input: 0, output: 0 } },
    skippedLines: 0,
    builtAt: '2026-08-24T00:00:00.000Z'
  }
}

describe('일별 요약이 만들어지는 소식', () => {
  let events: DayStreamEvent[]

  beforeEach(() => {
    initCache(mkdtempSync(join(tmpdir(), 'worklog-daystream-')))
    events = []
    setDayStreamListener((e) => events.push(e))
    plan.retry = false
    plan.fail = false
    vi.mocked(runClaude).mockClear()
  })
  afterEach(() => setDayStreamListener(null))

  it('시작, 생각, 조각, 끝을 그 날짜로 차례대로 보낸다', async () => {
    await ensureDaySummary(DATE, { preCollected: digest() })

    expect(events.map((e) => e.kind)).toEqual(['start', 'thinking', 'delta', 'delta', 'end'])
    expect(events.every((e) => e.date === DATE && e.attempt === 1)).toBe(true)
    expect(new Set(events.map((e) => e.startedAt)).size).toBe(1)
    expect(
      events
        .filter((e) => e.kind === 'delta')
        .map((e) => e.text)
        .join('')
    ).toBe('{"headline": "결제 화면 개선"}')
  })

  it('재시도하면 시도 횟수를 올려 다시 시작을 알린다', async () => {
    plan.retry = true
    await ensureDaySummary(DATE, { preCollected: digest() })

    expect(events.map((e) => `${e.kind}:${e.attempt}`)).toEqual([
      'start:1',
      'start:2',
      'thinking:2',
      'delta:2',
      'delta:2',
      'end:2'
    ])
  })

  it('실패해도 끝을 알린다', async () => {
    plan.fail = true
    await expect(ensureDaySummary(DATE, { preCollected: digest() })).rejects.toThrow()
    expect(events.at(-1)?.kind).toBe('end')
  })

  it('받는 곳이 던져도 요약은 끝까지 만든다', async () => {
    setDayStreamListener(() => {
      throw new Error('창이 닫히는 중')
    })
    const s = await ensureDaySummary(DATE, { preCollected: digest() })
    expect(s.headline).toBe('결제 화면 개선')
  })

  it('받는 곳이 없으면 스트리밍으로 부르지 않는다', async () => {
    setDayStreamListener(null)
    await ensureDaySummary(DATE, { preCollected: digest() })
    expect(vi.mocked(runClaude).mock.calls[0]?.[1].onStream).toBeUndefined()
  })
})
