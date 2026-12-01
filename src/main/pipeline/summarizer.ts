import { rm, stat } from 'node:fs/promises'
import {
  claudeWorkdir,
  dayCandidatePath,
  dayDigestPath,
  daySummaryPath,
  knownReposPath,
  periodPath,
  readJson,
  writeJsonAtomic
} from '../cache'
import { claudeDefaultModel, locateClaude } from '../claude/locate'
import {
  extractJson,
  runClaude,
  type ClaudeRunOptions,
  type RunResult,
  type StreamEvent
} from '../claude/run'
import { renderTemplate } from '../prompts'
import { getSettings } from '../settings'
import {
  todayKst,
  monthRange,
  shortDateKo,
  weekRange,
  weekdayKo
} from '@shared/dates'
import type {
  ActivityCache,
  DayDigest,
  DayStreamEvent,
  DaySummary,
  PeriodPart,
  PeriodPartKind,
  PeriodRequest,
  PeriodSummary,
  RangeStatus
} from '@shared/types'
import { renderDigestText } from '@shared/digest-text'
import { activeDatesInRange, activityInRange, recordScanned } from './activity'
import { collectDigests } from './collector'
import { attachCommits } from './commits'
import { buildDigest, digestHash, isActiveDigest } from './digest'
import { throwIfCancelled, type ProgressFn } from './queue'

async function claudeOpts(): Promise<ClaudeRunOptions> {
  const s = await getSettings()
  return {
    claudePath: await locateClaude(s.claudePath),
    model: s.model,
    // 응답의 modelUsage 에는 보조 호출(haiku)까지 섞여 온다. 'default' 로 두면
    // --model을 주지 않으므로, 어느 것이 본 모델인지 가릴 단서가 이 이름뿐이다.
    defaultModelName: s.model === 'default' ? await claudeDefaultModel() : null,
    cwd: claudeWorkdir()
  }
}

function emptyDigest(date: string): DayDigest {
  return buildDigest({ date, projects: new Map(), sources: new Map() }, 0)
}

/**
 * 캐시를 그대로 써도 되는지. 읽은 소스 파일이 하나도 바뀌지 않았을 때만 참이다.
 *
 * '하루가 끝난 뒤에 만들었으면 확정'은 사실이 아니었다. 여러 날에 걸치는 긴 세션의
 * 로그 파일에는 옛 날짜 타임스탬프를 가진 레코드가 나중에 덧붙는다. 실측: 8/22
 * 다이제스트를 8/23 00:30에 만들었는데도 프롬프트 16개가 빠졌고, 그 세션 파일에서
 * 8/23 레코드보다 뒤에 적힌 8/22 레코드가 1380개였다.
 *
 * 그래서 시각이 아니라 파일을 본다. 소스 파일 몇 개 stat이라 1ms도 안 걸린다.
 * sources가 없는 옛 캐시는 판정할 수 없으므로 쓰지 않는다. 한 번 다시 읽으면
 * sources가 붙어 그 뒤로는 이 검사만으로 끝난다.
 */
async function digestUsable(d: DayDigest): Promise<boolean> {
  if (!d.sources) return false
  for (const src of d.sources) {
    try {
      const st = await stat(src.path)
      if (st.mtimeMs !== src.mtimeMs) return false
    } catch {
      // 파일이 사라졌다. 다시 읽으면 결과가 오히려 줄어들므로 캐시를 그대로 쓴다.
      // Claude Code가 자체 보존 기간에 따라 옛 로그를 지운 경우다.
    }
  }
  return true
}

export interface DigestOptions {
  /** 캐시를 무시하고 원본 로그를 다시 스캔한다 (사용자의 "새로고침") */
  force?: boolean
  /** 원본 로그 위치. 테스트에서 실제 ~/.claude(500MB)를 읽지 않도록 둔다 */
  claudeDir?: string
}

/**
 * 그 날의 원본 내역과 그 출처.
 *
 * - cached: 읽은 소스 파일이 그대로여서 캐시를 썼다. 다시 읽어도 같다
 * - scanned: 그렇지 않아 방금 원본을 읽었다
 *
 * 낡은 것을 화면에 주고 사용자가 '새로고침'을 누르게 두지 않는다. 낡음을 정확히
 * 알 수 있으면 그 자리에서 다시 읽는 것이 맞다. 비용은 그 날짜를 처음 펼칠 때
 * 한 번뿐이고(렌더러가 메모리에 들고 있다), 다시 읽으면 sources가 붙어 그 뒤로는
 * stat 몇 번으로 끝난다.
 */
export type DigestState = 'scanned' | 'cached'

/** 커밋을 읽어 본 저장소 목록 (knownReposPath) */
interface KnownRepos {
  dirs: string[]
}

/**
 * 원본에 그날 작성한 커밋을 붙이고, 이번에 확인한 저장소를 기억해 둔다.
 * 기억해 둔 저장소는 그 저장소에서 한 대화를 모두 지워도 계속 본다.
 */
async function withCommits(
  digests: Map<string, DayDigest>,
  start: string,
  end: string,
  claudeDir?: string
): Promise<void> {
  const known = (await readJson<KnownRepos>(knownReposPath()))?.dirs ?? []
  const found = await attachCommits(digests, start, end, {
    excludeCwds: [claudeWorkdir()],
    knownRepos: known,
    ...(claudeDir ? { claudeDir } : {})
  })
  // git이 없어 확인하지 못했으면 기억해 둔 목록을 지우지 않는다
  if (!found) return
  const next = [...new Set(found)].sort()
  if (next.join('\n') !== [...known].sort().join('\n')) {
    const data: KnownRepos = { dirs: next }
    await writeJsonAtomic(knownReposPath(), data)
  }
}

export async function ensureDayDigest(
  date: string,
  opts: DigestOptions = {}
): Promise<{ digest: DayDigest; state: DigestState }> {
  if (!opts.force) {
    const cachedDigest = await readJson<DayDigest>(dayDigestPath(date))
    if (cachedDigest && (await digestUsable(cachedDigest))) {
      // 커밋을 모으기 전에 만든 캐시다.
      // 프롬프트는 다시 읽지 않고 커밋만 붙인다.
      // 다시 읽으면 그사이 지운 대화만큼 원본이 줄어든다.
      if (!cachedDigest.commits) {
        await withCommits(new Map([[date, cachedDigest]]), date, date, opts.claudeDir)
        await writeJsonAtomic(dayDigestPath(date), cachedDigest)
      }
      return { digest: cachedDigest, state: 'cached' }
    }
  }
  const { digests } = await collectDigests(date, date, {
    excludeCwds: [claudeWorkdir()],
    ...(opts.claudeDir ? { claudeDir: opts.claudeDir } : {})
  })
  // 대화가 하나도 남지 않은 날에도 그날 커밋은 원본에 보이게 둔다
  if (!digests.has(date)) digests.set(date, emptyDigest(date))
  await withCommits(digests, date, date, opts.claudeDir)
  const digest = digests.get(date) as DayDigest
  await writeJsonAtomic(dayDigestPath(date), digest)
  return { digest, state: 'scanned' }
}

export async function getCachedDaySummary(date: string): Promise<DaySummary | null> {
  return readJson<DaySummary>(daySummaryPath(date))
}

export async function getDayCandidate(date: string): Promise<DaySummary | null> {
  return readJson<DaySummary>(dayCandidatePath(date))
}

/**
 * 구간의 활동일과, 그중 요약이 끝난 날짜.
 * end를 오늘로 잘라낸다. 아직 오지 않은 날을 "활동 없음"으로 보이면 안 된다.
 *
 * '요약이 끝났다'의 기준은 캐시 존재 여부다. 활동 없음(empty) 센티널도 끝난 것으로
 * 센다. 그러지 않으면 백필이 그 날짜를 건너뛰는데 상태는 미요약으로 남아, 밀린
 * 개수가 영원히 0이 되지 않고 기간 요약 버튼이 열리지 않는다.
 */
/**
 * 구간의 활동 현황. 다이제스트를 만들지 않는 싼 길을 쓴다.
 * 이것은 화면을 열 때마다, 구간을 옮길 때마다 도는 경로다.
 *
 * @param opts 활동 인덱스 사용 방식. activeDatesInRange로 그대로 넘긴다
 */
/**
 * 그 요약을 다시 만들 필요가 없는가.
 *
 * 요약에는 만들 때 쓴 다이제스트의 해시가 들어 있다. 원본 로그가 늘었거나 파싱 규칙이
 * 바뀌면 해시가 달라지므로, 파일이 있다는 것만으로 끝났다고 볼 수 없다.
 * 다이제스트가 없으면 판단할 근거가 없다. 그 경우는 맞는 것으로 둔다.
 *
 * 해시가 달라도 끝난 것으로 보는 경우가 둘 있다.
 * 원본이 요약을 만들 때보다 줄었으면 Claude Code가 보존 기간에 따라 옛 로그를 지운 것이다.
 * 이것을 밀린 날짜로 세면, 이미 정리된 기간에 '밀린 1일'이 뜨고 그것을 누르면 남은 찌꺼기로 요약이 덮인다.
 * 사용자가 새 요약과 비교한 뒤 기존 것을 남기기로 한 원본도 다시 묻지 않는다.
 */
export function summaryMatches(cached: DaySummary, digest: DayDigest | null | undefined): boolean {
  if (!digest) return true
  const h = digestHash(digest)
  if (cached.digestHash === h || cached.keptHash === h) return true
  return cached.promptCount !== undefined && digest.totals.promptCount < cached.promptCount
}

/** 비교를 기다리는 새 요약이 지금 원본으로 만든 것인가. 그렇다면 다시 만들 것이 없다 */
function candidateMatches(c: DaySummary | null, digest: DayDigest | null | undefined): boolean {
  return !!c && !!digest && c.digestHash === digestHash(digest)
}

export async function getRangeStatus(
  start: string,
  end: string,
  opts: { refresh?: boolean; indexOnly?: boolean } = {}
): Promise<{ status: RangeStatus; cache: ActivityCache }> {
  const today = todayKst()
  const endClamped = end > today ? today : end
  if (start > endClamped) {
    return {
      status: { start, end: endClamped, activeDays: [], summarizedDays: [], candidateDays: [] },
      cache: { cachedDays: 0, scannedDays: 0, pendingDays: 0, builtAt: null }
    }
  }
  const { dates, cache } = await activeDatesInRange(start, endClamped, opts)
  const summarizedDays: string[] = []
  const candidateDays: string[] = []
  for (const d of dates) {
    const cached = await getCachedDaySummary(d)
    if (!cached) continue
    const candidate = await getDayCandidate(d)
    if (candidate) candidateDays.push(d)
    // 원본을 새로 읽는 것은 이 함수의 계약이 아니다. 이미 있는 다이제스트 캐시와만 대조한다
    const digest = await readJson<DayDigest>(dayDigestPath(d))
    // 지금 원본으로 만든 새 요약이 비교를 기다리고 있으면 밀린 것이 아니라 고를 차례다
    if (summaryMatches(cached, digest) || candidateMatches(candidate, digest)) summarizedDays.push(d)
  }
  return {
    status: { start, end: endClamped, activeDays: dates, summarizedDays, candidateDays },
    cache
  }
}

/**
 * 구간의 미요약 활동일을 하나씩 순차 생성한다. 조합은 하지 않는다.
 *
 * 기간 요약과 분리한 이유: 예전에는 '주간 요약' 한 번이 조용히 claude를 N+1 번
 * 불렀다. 비싼 단계(날짜 수만큼)와 싼 단계(1번)를 갈라놓으면 누르기 전에 비용을
 * 볼 수 있고, 중간에 중단하는 것도 의미가 생긴다.
 *
 * 요약이 있고 그 해시가 지금 원본과 같은 날짜는 건너뛴다. 파일만 보고 건너뛰면 파싱
 * 규칙이 바뀌어도 옛 요약이 영원히 남는다. 오늘치가 낡았을 수 있지만 그건 '오늘 하루
 * 정리하기'가 강제 재생성으로 담당한다.
 */
export async function backfillRange(
  start: string,
  end: string,
  onProgress?: ProgressFn,
  /** 요약이 이미 있고 원본도 그대로인 날짜까지 다시 만든다. 프롬프트나 모델을 바꾼 뒤 쓴다 */
  force = false
): Promise<RangeStatus> {
  const today = todayKst()
  const endClamped = end > today ? today : end
  if (start > endClamped) {
    return { start, end: endClamped, activeDays: [], summarizedDays: [], candidateDays: [] }
  }

  onProgress?.({ done: 0, total: 0, currentDate: null, phase: 'scan' })
  const { dates, digests } = await activityInRange(start, endClamped)
  // 이미 원본을 훑었다. 그 결과를 남겨 두지 않으면 정리가 끝난 직후의
  // 목록 조회가 같은 500MB를 다시 읽는다.
  await recordScanned(digests, start, endClamped)
  // 요약에 넣을 커밋을 붙인다.
  // 날짜마다 따로 읽지 않고 기간 전체를 저장소마다 한 번에 읽는다.
  await withCommits(digests, start, endClamped)

  const todo: string[] = []
  for (const d of dates) {
    if (force) {
      todo.push(d)
      continue
    }
    const cached = await getCachedDaySummary(d)
    const digest = digests.get(d)
    // 방금 원본을 훑어 만든 다이제스트가 있다. 여기서의 대조가 가장 정확하다
    if (cached && summaryMatches(cached, digest)) continue
    if (cached && candidateMatches(await getDayCandidate(d), digest)) continue
    todo.push(d)
  }

  for (let i = 0; i < todo.length; i++) {
    throwIfCancelled()
    const date = todo[i]
    onProgress?.({ done: i, total: todo.length, currentDate: date, phase: 'summarize' })
    const digest = digests.get(date)
    await ensureDaySummary(date, {
      ...(digest ? { preCollected: digest } : {}),
      ...(force ? { force: true } : {})
    })
  }
  onProgress?.({ done: todo.length, total: todo.length, currentDate: null, phase: 'summarize' })

  return (await getRangeStatus(start, end)).status
}

interface DayJson {
  headline?: string
  items?: { project?: string; work?: string }[]
  keywords?: string[]
}

/** 같은 날짜의 요약이 동시에 두 번 생성되지 않게 진행 중인 작업을 공유한다 */
const inflight = new Map<string, Promise<DaySummary>>()

/**
 * 일별 요약이 만들어지는 대로 소식을 받을 곳이다.
 * 화면이 등록하고, 비어 있으면 예전처럼 json 한 덩이로 받는다.
 */
let dayStreamListener: ((e: DayStreamEvent) => void) | null = null

export function setDayStreamListener(fn: ((e: DayStreamEvent) => void) | null): void {
  dayStreamListener = fn
}

/**
 * 일별 요약을 쓰는 claude 호출이다.
 * 받는 곳이 있으면 글이 만들어지는 대로 흘린다.
 *
 * 일별 요약은 수십 초가 걸리는데, 예전에는 끝날 때까지 화면에 변화가 없어 멈춘 것과 구별되지 않았다.
 * 누른 날짜만이 아니라 전체 정리와 자동 실행도 이 길을 지나므로 여기서 한 번에 알린다.
 */
async function runDayClaude(date: string, prompt: string): Promise<RunResult> {
  const opts = await claudeOpts()
  const listener = dayStreamListener
  if (!listener) return runClaude(prompt, opts)
  let startedAt = Date.now()
  let attempt = 1
  const send = (e: Pick<DayStreamEvent, 'kind' | 'text' | 'count'>): void => {
    // 화면에 알리지 못해도 요약은 끝까지 만든다
    try {
      listener({ date, startedAt, attempt, ...e })
    } catch {
      // 창이 닫히는 중일 수 있다
    }
  }
  send({ kind: 'start' })
  try {
    return await runClaude(prompt, {
      ...opts,
      onStream: (e) => {
        if (e.kind === 'reset') {
          // 재시도는 처음부터 다시 쓴다.
          // 화면도 받은 글을 버리고 시간을 새로 센다.
          attempt += 1
          startedAt = Date.now()
          send({ kind: 'start' })
        } else if (e.kind === 'tokens') {
          send({ kind: 'tokens', count: e.count })
        } else {
          send({ kind: e.kind, text: e.text })
        }
      }
    })
  } finally {
    send({ kind: 'end' })
  }
}

/**
 * 일별 요약을 확보한다. digestHash가 같은 캐시가 있으면 claude를 호출하지 않는다.
 * @param preCollected 기간 스캔에서 이미 만든 다이제스트 (재수집 방지)
 */
export function ensureDaySummary(
  date: string,
  opts: { force?: boolean; preCollected?: DayDigest } = {}
): Promise<DaySummary> {
  const key = `${date}:${opts.force ? 'force' : ''}`
  const running = inflight.get(key)
  if (running) return running
  const p = generateDaySummary(date, opts).finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

async function generateDaySummary(
  date: string,
  opts: { force?: boolean; preCollected?: DayDigest }
): Promise<DaySummary> {
  // preferCache를 주지 않는다. 낡은 캐시면 다시 훑는다. 뒤에 claude 호출이 수십 초
  // 붙으므로 2.5초 재스캔은 묻히고, 불완전한 데이터로 요약이 굳는 것이 훨씬 비싸다.
  const digest = opts.preCollected ?? (await ensureDayDigest(date)).digest
  if (opts.preCollected) await writeJsonAtomic(dayDigestPath(date), digest)

  const hash = digestHash(digest)
  const cachedSummary = await getCachedDaySummary(date)
  if (cachedSummary && cachedSummary.digestHash === hash && !opts.force) return cachedSummary

  const settings = await getSettings()
  // 지난 날짜에 쓸 만한 요약이 이미 있으면 덮지 않는다.
  // 오늘은 하루가 끝나지 않아 원본이 늘기만 하고, 사용자가 '오늘 하루 정리하기'를 누르는 것이 곧 새로 쓰라는 뜻이다.
  const prev = cachedSummary && !cachedSummary.empty && date !== todayKst() ? cachedSummary : null

  if (!isActiveDigest(digest)) {
    // 요약이 있던 날의 원본이 통째로 사라졌다.
    // '활동 없음'으로 덮으면 그 날이 목록에서도 빠진다.
    if (prev) {
      const kept = { ...prev, keptHash: hash }
      await writeJsonAtomic(daySummaryPath(date), kept)
      return kept
    }
    const summary: DaySummary = {
      date,
      digestHash: hash,
      model: settings.model,
      generatedAt: new Date().toISOString(),
      empty: true
    }
    await writeJsonAtomic(daySummaryPath(date), summary)
    return summary
  }

  const prompt = renderTemplate(settings.prompts.day, {
    date,
    weekday: weekdayKo(date),
    digest: renderDigestText(digest)
  })
  const run = await runDayClaude(date, prompt)
  const parsed = extractJson<DayJson>(run.text)

  const summary: DaySummary = {
    date,
    digestHash: hash,
    model: settings.model,
    // 실제로 응답한 모델. 'CLI 기본 모델'이 무엇이었는지 나중에 알 방법이 이것뿐이다
    modelName: run.model ?? undefined,
    generatedAt: new Date().toISOString(),
    ...(parsed
      ? {
          headline: parsed.headline ?? '',
          items: (parsed.items ?? [])
            .filter((i) => i && (i.project || i.work))
            .map((i) => ({ project: i.project ?? '', work: i.work ?? '' })),
          keywords: parsed.keywords ?? []
        }
      : { fallbackText: run.text.trim() }),
    promptCount: digest.totals.promptCount
  }
  // 기존 요약은 그대로 두고 새 것은 옆에 둔다.
  // 무엇이 나은지는 사용자가 보고 고른다.
  // 원본이 줄었거나 모델이 덜 쓴 경우를 여기서 기계적으로 가를 수 없다.
  if (prev) {
    await writeJsonAtomic(dayCandidatePath(date), summary)
    return prev
  }
  await writeJsonAtomic(daySummaryPath(date), summary)
  await rm(dayCandidatePath(date), { force: true })
  return summary
}

/**
 * 비교를 기다리던 새 요약을 정리한다.
 * - use: 새 요약으로 바꾼다
 * - keep: 기존 요약을 남기고, 그 새 요약을 만든 원본에 대해서는 다시 밀린 날짜로 세지 않는다
 */
export async function resolveCandidate(date: string, choice: 'use' | 'keep'): Promise<DaySummary> {
  const candidate = await getDayCandidate(date)
  const current = await getCachedDaySummary(date)
  if (!candidate) {
    if (current) return current
    throw new Error('비교할 새 요약이 없습니다')
  }
  const result =
    choice === 'use' || !current ? candidate : { ...current, keptHash: candidate.digestHash }
  await writeJsonAtomic(daySummaryPath(date), result)
  await rm(dayCandidatePath(date), { force: true })
  return result
}

export function periodRangeOf(req: PeriodRequest): { start: string; end: string } {
  return req.kind === 'week' ? weekRange(req.key) : monthRange(req.key)
}

function periodLabelOf(req: PeriodRequest, start: string, end: string): string {
  if (req.kind === 'month') {
    const [y, m] = req.key.split('-').map(Number)
    return `${y}년 ${m}월`
  }
  return `${shortDateKo(start)}~${shortDateKo(end)} 주간`
}

/**
 * 한 줄 요약에 넘기는 데이터. 날짜별 헤드라인만 모은다.
 * 항목까지 같이 넘기면 한 줄이 항목 나열로 흐른다.
 */
export function renderHeadlineLines(summaries: DaySummary[]): string {
  const lines: string[] = []
  for (const s of summaries) {
    if (s.empty) continue
    // JSON 파싱이 실패한 날은 헤드라인이 없다. 원문 앞머리로 대신한다
    const head = s.headline ?? s.fallbackText?.replace(/\s+/g, ' ').slice(0, 120) ?? ''
    if (head) lines.push(`${shortDateKo(s.date)}: ${head}`)
  }
  return lines.join('\n')
}

/**
 * 상세 요약에 넘기는 데이터. 날짜별 항목만 모은다.
 * 날짜로 묶어 둔다. 여러 날에 걸친 같은 작업을 하나로 합치려면 날짜가 보여야 한다.
 */
export function renderItemLines(summaries: DaySummary[]): string {
  const blocks: string[] = []
  for (const s of summaries) {
    if (s.empty) continue
    if (s.fallbackText) {
      blocks.push(`${shortDateKo(s.date)}\n  ${s.fallbackText.replace(/\s+/g, ' ').slice(0, 300)}`)
      continue
    }
    const items = s.items ?? []
    if (items.length === 0) continue
    blocks.push(
      [shortDateKo(s.date), ...items.map((i) => `  - [${i.project}] ${i.work}`)].join('\n')
    )
  }
  return blocks.join('\n')
}

/**
 * 캐시된 기간 요약. 기간이 끝나기 전에 만들어져 일부만 반영된 요약은
 * stale=true로 표시해 UI가 "N일까지만 반영됨"을 알릴 수 있게 한다.
 */
/** 디스크에 남아 있는 옛 형태들. 부분으로 나누기 전까지 두 번 모양이 바뀌었다 */
type StoredPeriod = Omit<PeriodSummary, 'overview' | 'detail'> & {
  overview?: PeriodPart | string | null
  detail?: PeriodPart | string | null
  /** 나누기 전: 상세 하나만 최상위 text에 있었다 */
  text?: string
  model?: string
  generatedAt?: string
}

/**
 * 옛 형태를 지금 형태로 맞춘다. 버리면 이미 만들어 둔 요약이 빈칸으로 보인다.
 * - text 하나만 있던 것: 그 글은 지금의 '내용'과 같은 자리다
 * - 문자열 overview/detail: 부분별 메타데이터가 없던 중간 형태다
 */
function normalizePeriod(key: string, c: StoredPeriod): PeriodSummary {
  const meta = {
    end: c.end,
    model: c.model ?? 'default',
    generatedAt: c.generatedAt ?? ''
  }
  const asPart = (v: PeriodPart | string | null | undefined): PeriodPart | null => {
    if (!v) return null
    return typeof v === 'string' ? (v.trim() ? { text: v, ...meta } : null) : v
  }
  return {
    key,
    kind: c.kind,
    start: c.start,
    end: c.end,
    overview: asPart(c.overview),
    detail: asPart(c.detail ?? c.text)
  }
}

/** 부분마다 따로 판정한다. 제목은 수요일에, 내용은 금요일에 만들 수 있다 */
function withStale(p: PeriodSummary): PeriodSummary {
  const { end } = periodRangeOf({ kind: p.kind, key: p.key })
  const mark = (part: PeriodPart | null): PeriodPart | null =>
    part ? { ...part, stale: part.end < end } : null
  return { ...p, end, overview: mark(p.overview), detail: mark(p.detail) }
}

async function readPeriod(key: string): Promise<PeriodSummary | null> {
  const stored = await readJson<StoredPeriod>(periodPath(key))
  return stored ? normalizePeriod(key, stored) : null
}

export async function getCachedPeriod(key: string): Promise<PeriodSummary | null> {
  const p = await readPeriod(key)
  return p ? withStale(p) : null
}

/**
 * 이미 만들어 둔 일별 요약을 묶어 주간/월간 요약의 한 부분을 만든다. claude는 1번만 부른다.
 *
 * 부분씩 만든다. 제목과 내용은 보는 데이터가 다르고 고치고 싶은 쪽도 따로이기 때문에,
 * 한 번에 둘을 만들면 마음에 안 드는 한쪽 때문에 두 번을 다시 불러야 한다.
 *
 * 미요약 날짜가 남아 있어도 지금까지 요약된 날짜만으로 만든다.
 * 여기서 조용히 백필하지는 않는다.
 * 예전에 그렇게 해서 한 번의 클릭이 N+1 번 호출이 됐다.
 * 묶은 날짜를 남겨 두어 화면이 무엇이 빠졌는지 알릴 수 있게 한다.
 */
export async function ensurePeriodPart(
  req: PeriodRequest,
  part: PeriodPartKind,
  onStream?: (e: StreamEvent) => void
): Promise<PeriodSummary> {
  const { start, end } = periodRangeOf(req)
  const today = todayKst()
  if (start > today) throw new Error('아직 시작되지 않은 기간입니다')
  const endClamped = end > today ? today : end

  const { dates: activeDates } = await activeDatesInRange(start, endClamped)
  if (activeDates.length === 0) throw new Error('이 기간에는 Claude Code 활동 기록이 없습니다')

  const summaries: DaySummary[] = []
  for (const date of activeDates) {
    const cached = await getCachedDaySummary(date)
    if (cached && !cached.empty) summaries.push(cached)
  }
  if (summaries.length === 0) {
    throw new Error('요약된 날짜가 없습니다.\n날짜별 요약을 먼저 만드세요.')
  }
  const settings = await getSettings()
  const label = periodLabelOf(req, start, endClamped)

  // 부분마다 보는 데이터가 다르다. 제목은 날짜별 헤드라인만, 내용은 날짜별 항목만
  // 본다. 섞어 넘기면 제목이 항목을 압축한 문장이 되어 헤드라인을 묶은 것과 달라진다.
  const [tpl, data] =
    part === 'overview'
      ? [settings.prompts.periodOverview, renderHeadlineLines(summaries)]
      : [settings.prompts.periodDetail, renderItemLines(summaries)]
  const run = await runClaude(renderTemplate(tpl, { label, data }), {
    ...(await claudeOpts()),
    onStream
  })

  const made: PeriodPart = {
    text: run.text.trim(),
    end: endClamped,
    model: settings.model,
    modelName: run.model ?? undefined,
    generatedAt: new Date().toISOString(),
    days: summaries.map((x) => x.date)
  }
  // 다른 부분은 그대로 둔다. 제목을 다시 만들 때 내용이 사라지면 안 된다
  const prev = await readPeriod(req.key)
  const period: PeriodSummary = {
    key: req.key,
    kind: req.kind,
    start,
    end,
    overview: part === 'overview' ? made : (prev?.overview ?? null),
    detail: part === 'detail' ? made : (prev?.detail ?? null)
  }
  await writeJsonAtomic(periodPath(req.key), period)
  return withStale(period)
}

