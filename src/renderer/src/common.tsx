import { useEffect, useState, type ReactNode } from 'react'
import { kstDateTimeKo } from '@shared/dates'
import type { ModelChoice } from '@shared/types'

/** 설정의 모델 선택값을 사람이 읽는 이름으로 */
export function modelLabel(model: ModelChoice | string, defaultModel?: string | null): string {
  if (model === 'haiku') return 'Haiku 4.5'
  if (model === 'sonnet') return 'Sonnet 5'
  if (model === 'opus') return 'Opus 5'
  if (model === 'fable') return 'Fable 5'
  // 'CLI 기본 모델'만 적으면 그게 fable인지 opus인지 알 수 없다. 알아냈으면 밝힌다
  if (model === 'default') {
    return defaultModel ? `${shortModel(defaultModel)} (CLI 기본)` : 'CLI 기본 모델'
  }
  return model
}

/**
 * 모델명을 짧게. claude- 접두어와 [1m] 같은 꼬리표를 떼고 날짜도 뗀다.
 * claude-fable-5 -> fable-5, claude-haiku-4-5-20251001 -> haiku-4.5
 */
export function shortModel(name: string): string {
  const base = name
    .replace(/^claude-/, '')
    .replace(/\[[^\]]*\]$/, '')
    .replace(/-\d{8}$/, '')
  // haiku-4-5처럼 버전이 하이픈으로 갈린 것만 점으로 되돌린다
  return base.replace(/-(\d+)-(\d+)$/, '-$1.$2')
}

/**
 * 요약 아래에 찍는 모델 표기. 실제로 응답한 모델명이 있으면 그것을 쓴다.
 * 'CLI 기본 모델'만 적으면 그게 fable인지 opus인지 화면에서 알 수 없다.
 */
export function madeByLabel(model: string, modelName?: string): string {
  if (!modelName) return modelLabel(model)
  const short = shortModel(modelName)
  // 고른 값이 'default'면 실제 이름만으로는 그것이 CLI 설정이었다는 사실이 사라진다
  return model === 'default' ? `${short} (CLI 기본)` : short
}

/** invoke 에러를 사용자 문구로 (Electron이 붙이는 접두어 제거) */
/**
 * 즉시 뜨는 말풍선. title 속성의 네이티브 툴팁은 뜨기까지 약 1초 걸리고
 * 그 지연을 페이지에서 바꿀 수 없어서 직접 그린다.
 *
 * 부모에 `tip-host` 클래스를 달아야 그 부모를 기준으로 위치가 잡힌다.
 * 창 폭(432px)이 고정이라 자동 뒤집기 없이 호출부에서 방향을 지정한다.
 *
 * @param toLeft 오른쪽 끝에 붙는 대상. 왼쪽으로 펼친다
 * @param up 창 아래쪽에 붙는 대상. 위로 펼친다
 */
export function Tip({
  text,
  toLeft,
  up
}: {
  text: string
  toLeft?: boolean
  up?: boolean
}): ReactNode {
  const cls = ['tip', toLeft ? 'to-left' : '', up ? 'up' : ''].filter(Boolean).join(' ')
  return <span className={cls}>{text}</span>
}

/**
 * 요약을 만든 내력. 모델과 시각을 라벨 둘로 갈라 놓는다.
 *
 * 전에는 'haiku-4.5 · 2026-08-23 21:56' 처럼 가운뎃점으로 이었다. 그러면 한 줄 산문이
 * 되어 어느 쪽이 모델이고 어느 쪽이 시각인지 읽어서 갈라야 한다. 라벨은 경계가 있어
 * 눈에 두 덩이로 들어온다.
 *
 * warn을 주면 오른쪽에 (!) 표식이 붙고 사연은 말풍선이 맡는다. 그 문장을 줄로
 * 늘어놓지 않는다. 늘 참인 사실이 아니라 예외라서, 자리를 상시 차지하면 정작
 * 결과물인 요약 문장과 무게가 같아진다.
 */
export function MadeBy({
  model,
  modelName,
  at,
  warn
}: {
  model: string
  modelName?: string
  at: string
  /** 있으면 (!) 표식과 말풍선을 붙인다 */
  warn?: string
}): ReactNode {
  return (
    <div className="madeby">
      <span className="badge">{madeByLabel(model, modelName)}</span>
      {/* 낡았으면 시각 라벨 자체를 빨갛게 물들이고 거기에 말풍선을 붙인다. 옆에 (!)를
          따로 띄우면 글리프가 하나 더 늘 뿐이고, 정작 문제인 것은 이 시각이다.
          tabIndex를 주어야 키보드로도 열린다 (.tip-host:focus-visible). */}
      {warn ? (
        <span className="badge warn tip-host" tabIndex={0} aria-label={warn}>
          {kstDateTimeKo(at)}
          <Tip up text={warn} />
        </span>
      ) : (
        <span className="badge">{kstDateTimeKo(at)}</span>
      )}
    </div>
  )
}

/** claude --version 출력은 "2.1.234 (Claude Code)" 형태다. 좁은 줄에서는 번호만 쓴다 */
export function shortVersion(v: string): string {
  return v.replace(/\s*\(Claude Code\)\s*/, '').trim()
}

export function errMsg(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function CopyButton({
  text,
  label = '복사',
  primary = false
}: {
  text: string
  label?: string
  primary?: boolean
}): ReactNode {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      className={`btn${primary ? ' primary' : ''}`}
      onClick={() => {
        void window.api.copyToClipboard(text).then(() => {
          setDone(true)
          setTimeout(() => setDone(false), 1500)
        })
      }}
    >
      {done ? '복사됨 ✓' : label}
    </button>
  )
}

/**
 * 진행 중임을 알리는 줄.
 *
 * 라벨에 '…'을 붙이지 않는다. 폭을 더 먹으면서도 멈춰 있어서, 정말 도는 중인지는
 * 알려주지 못한다. 도는 원이 그 일을 하고 폭은 10px로 고정이다.
 * (⏳ 이모지도 같은 이유로 뺐다. 그림만 모래시계일 뿐 움직이지 않는다.)
 */
export function Spinner({ label }: { label: string }): ReactNode {
  return (
    <div className="muted">
      <span className="spin" /> {label}
    </div>
  )
}

/**
 * 시작한 뒤 흐른 시간. 초가 올라가는 것만으로 '멈춘 것이 아니다'가 전해진다.
 * 모델이 아무것도 보내지 않는 구간이 수십 초라, 모델의 신호에 기대면 화면이 죽는다.
 */
export function Elapsed({ since }: { since: number }): ReactNode {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    // 초가 바뀌는 순간에 맞춰 갱신한다.
    // 일정 간격으로 세면 같은 시작 시각을 보는 두 표시(행 배지와 상세)가 마운트한 때에 따라 1초씩 어긋난다.
    const untilNextSecond = (n: number): number => 1000 - ((n - since) % 1000) + 5
    let t: ReturnType<typeof setTimeout>
    const tick = (): void => {
      const n = Date.now()
      setNow(n)
      t = setTimeout(tick, untilNextSecond(n))
    }
    setNow(Date.now())
    t = setTimeout(tick, untilNextSecond(Date.now()))
    return () => clearTimeout(t)
  }, [since])
  return <>{Math.max(0, Math.floor((now - since) / 1000))}초</>
}
