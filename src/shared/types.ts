import type { Span } from './span'

export type { Span }

/**
 * 요약에 쓸 모델. CLI의 --model이 받는 별칭을 그대로 쓴다.
 * 'default' 는 --model을 주지 않는다는 뜻이고, 그때는 CLI 설정을 따른다.
 */
export type ModelChoice = 'default' | 'haiku' | 'sonnet' | 'opus' | 'fable'

/** 매일 자동실행 모드: 끄기 / 컨펌 후 실행 / 조용히 실행 */
export type DailyAutoMode = 'off' | 'confirm' | 'silent'
/** 자동 실행이 요약할 날 */
export type DailySubject = 'today' | 'yesterday'

/** 사용자가 설정 탭에서 자유롭게 편집하는 프롬프트 템플릿 */
export interface PromptTemplates {
  /** 일일 요약. 플레이스홀더: {date} {weekday} {digest} */
  day: string
  /**
   * 주간/월간 한 줄 요약. {data}로 일별 헤드라인만 받는다.
   * 상세 항목을 같이 넘기면 한 줄이 항목 나열로 흐른다. 플레이스홀더: {label} {data}
   */
  periodOverview: string
  /**
   * 주간/월간 상세 요약. {data}로 일별 항목만 받는다. 플레이스홀더: {label} {data}
   */
  periodDetail: string
}

export interface Settings {
  /** null이면 자동 탐지 */
  claudePath: string | null
  model: ModelChoice
  /**
   * 요약 탭에서 마지막으로 고른 구간 단위. 탭을 옮기면 요약 화면이 언마운트돼
   * 화면 상태만으로는 남지 않고, 앱을 다시 켜도 되돌아간다. 그래서 설정에 남긴다.
   */
  span: Span
  dailyAuto: DailyAutoMode
  /** "HH:mm" (KST, 로컬 시각) */
  dailyTime: string
  /**
   * 자동 실행이 요약할 날.
   *
   * 저녁에 돌리면 오늘이 맞지만, 아침에 돌리면 그날은 몇 시간치뿐이라 사실상 빈다.
   * 보통 어제 한 일을 오늘 아침에 보고하므로 시각에 따라 자연스러운 대상이 다르다.
   */
  dailySubject: DailySubject
  /**
   * 요약에서 뺄 요일. 0(일) ~ 6(토). 빈 배열이면 모든 요일을 본다.
   *
   * 사람이 쉬는 날에도 자동화가 claude를 부르면 그 기계 프롬프트가 그날의 업무로
   * 요약된다. isMeta로는 걸러지지 않는다. 그것은 Claude Code가 주입한 표식인데,
   * 외부 프로그램이 보낸 것은 사람이 친 것과 구별되지 않기 때문이다.
   *
   * 활동 인덱스에는 반영하지 않고 목록을 내보낼 때만 거른다. 설정을 되돌리면
   * 원본을 다시 훑지 않고 그 날들이 그대로 돌아와야 한다.
   */
  excludeWeekdays: number[]
  /**
   * 원본 추출(digest) 캐시 보관 기간(개월). 0이면 무제한.
   * AI 요약 캐시는 용량이 미미해 영구 보관하며,
   * ~/.claude 원본 로그는 이 앱이 절대 삭제하지 않는다.
   */
  retentionMonths: number
  prompts: PromptTemplates
}

export interface DigestPrompt {
  hhmm: string
  text: string
  /** 유사 프롬프트 병합 개수 (2 이상일 때만 존재) */
  repeat?: number
}

export interface ProjectDigest {
  /** cwd의 basename */
  name: string
  cwd: string
  branches: string[]
  sessionCount: number
  promptCount: number
  toolCallCount: number
  tokens: { input: number; output: number }
  prompts: DigestPrompt[]
  /** 절단 예산 초과로 생략된 프롬프트 수 */
  overflow?: number
}

/** 그날 작성한 내 git 커밋 하나 */
export interface DigestCommit {
  /**
   * 작성 시각(KST HH:MM)이다.
   * 체리픽이나 리베이스로 바뀌는 커밋 시각이 아니다.
   */
  hhmm: string
  subject: string
  /** 본문 앞부분 (본문이 없는 커밋이면 없다) */
  body?: string
}

/** 저장소 하나에서 그날 작성한 내 커밋 */
export interface RepoCommits {
  /**
   * 저장소 폴더 이름이다.
   * 워크트리에서 작업했어도 원래 저장소 이름이다.
   */
  name: string
  /**
   * 이 커밋을 함께 보일 원본 프로젝트의 cwd.
   * 그날 이 저장소에서 한 대화가 남아 있지 않으면 없다.
   */
  projectCwd?: string
  commits: DigestCommit[]
  /** 하루 상한을 넘어 뺀 커밋 수 */
  overflow?: number
}

/**
 * 다이제스트를 만들 때 읽은 로그 파일 하나.
 *
 * 이것이 필요한 이유. '하루가 지나면 그 날 기록은 더 안 생긴다'가 사실이 아니다.
 * 여러 날에 걸치는 긴 세션의 로그 파일에는 옛 날짜 타임스탬프를 가진 레코드가
 * 나중에 덧붙는다. 실측: 8/22 다이제스트를 8/23 00:30에 만들었는데(하루가 끝난
 * 뒤다) 프롬프트 16개가 빠졌다. 그 세션 파일에서 8/23 레코드보다 뒤에 적힌 8/22
 * 레코드가 1380개였다.
 *
 * 그래서 만든 시각만으로는 완결성을 알 수 없고, 읽은 파일이 그 뒤에 바뀌었는지를
 * 봐야 한다. mtime 비교는 파일 몇 개 stat이라 1ms도 안 걸린다.
 */
export interface DigestSource {
  path: string
  /** 읽던 시점의 mtime (epoch ms) */
  mtimeMs: number
}

export interface DayDigest {
  /** KST 기준 YYYY-MM-DD */
  date: string
  projects: ProjectDigest[]
  totals: {
    sessionCount: number
    promptCount: number
    toolCallCount: number
    tokens: { input: number; output: number }
  }
  skippedLines: number
  builtAt: string
  /**
   * 이 날짜의 레코드가 실제로 나온 로그 파일들. 없으면 옛 캐시다(판정 불가).
   * 이 날짜에 기여하지 않은 파일은 담지 않는다. 담으면 지난달 다이제스트가
   * 새 세션이 생길 때마다 낡은 것으로 잡힌다.
   */
  sources?: DigestSource[]
  /**
   * 그날 작성한 내 git 커밋을 저장소별로 모은 것이다.
   * 없으면 커밋을 모으기 전에 만든 옛 캐시다.
   *
   * 대화 로그만 보던 때는 대화를 지우면 그 작업이 요약에서 통째로 빠졌다.
   * 커밋은 대화를 지워도 저장소에 남는다.
   *
   * digestHash에는 넣지 않는다.
   * 넣으면 이 필드가 생긴 것만으로 지난 요약이 전부 낡은 것으로 잡힌다.
   */
  commits?: RepoCommits[]
}

/** 렌더러에 digest 원문 대신 넘기는 가벼운 메타 */
export interface DayDigestMeta {
  date: string
  projectNames: string[]
  promptCount: number
  skippedLines: number
}

export interface DaySummaryItem {
  project: string
  work: string
}

export interface DaySummary {
  date: string
  digestHash: string
  /** 설정에서 고른 값 ('default' | 'haiku' | ...) */
  model: string
  /**
   * 실제로 응답한 모델명 (예: claude-fable-5).
   * 'default'는 CLI 설정을 따르므로, 이것이 없으면 무엇이 만들었는지 알 수 없다.
   */
  modelName?: string
  generatedAt: string
  /** 활동 없는 날 센티널 */
  empty?: boolean
  headline?: string
  items?: DaySummaryItem[]
  keywords?: string[]
  /** JSON 파싱 실패 시 원문 텍스트 폴백 */
  fallbackText?: string
  /**
   * 만들 때 본 원본 프롬프트 수.
   * 지금 원본이 이보다 적으면 Claude Code가 옛 로그를 지운 것이다.
   * 그때 다시 만들면 남은 찌꺼기로 요약이 덮이므로 밀린 날짜로 세지 않는다.
   */
  promptCount?: number
  /**
   * 새 요약과 비교한 뒤 이 요약을 남기기로 고른 원본의 해시.
   * 이것이 없으면 기존 것을 골라도 원본 해시가 달라 계속 밀린 날짜로 잡힌다.
   */
  keptHash?: string
}

/**
 * 기간 요약의 한 부분.
 *
 * 부분마다 따로 만들 수 있으므로 만든 시각·모델·반영 범위도 부분마다 갖는다.
 * 하나로 두면 제목만 다시 만들어도 내용의 생성 시각까지 바뀌어 화면이 거짓말을 한다.
 */
export interface PeriodPart {
  text: string
  /** 만들 때 반영한 마지막 날짜 (오늘 이후로 잘린다) */
  end: string
  /** 설정에서 고른 값 */
  model: string
  /** 실제로 응답한 모델명 (예: claude-fable-5) */
  modelName?: string
  generatedAt: string
  /** 구간이 끝나기 전에 만들어 아직 덜 반영된 부분 (조회 시 계산) */
  stale?: boolean
  /**
   * 묶은 날짜.
   * 요약이 다 끝나지 않아도 만들 수 있으므로, 무엇이 빠졌는지 알려면 이것이 있어야 한다.
   * 이 필드가 생기기 전에 만든 것에는 없다.
   */
  days?: string[]
}

/** 기간 요약의 두 부분. 서로 다른 데이터를 보고 따로 만든다 */
export type PeriodPartKind = 'overview' | 'detail'

/**
 * 생성 중인 기간 요약의 소식. 어느 부분의 것인지 함께 보낸다.
 * thinking은 본문이 아직 없다는 뜻이다. 본문 첫 글자까지 수십 초 걸릴 수 있어,
 * 그 사이에도 화면이 살아 있으려면 이 신호가 필요하다.
 */
export interface PeriodStreamEvent {
  part: PeriodPartKind
  kind: 'reset' | 'thinking' | 'tokens' | 'delta'
  text?: string
  /** kind가 tokens일 때의 누적 생각 토큰 수 */
  count?: number
}

/**
 * 만들어지는 중인 일별 요약의 소식.
 * 날짜 요약은 화면 밖(전체 정리, 자동 실행)에서도 시작되므로 시작과 끝을 main이 알린다.
 * 화면이 중간에 붙어도 흐른 시간이 맞도록 매번 시작 시각과 시도 횟수를 함께 보낸다.
 */
export interface DayStreamEvent {
  date: string
  /** start는 새 시도의 시작이다. 재시도면 그때까지 받은 글을 버린다 */
  kind: 'start' | 'thinking' | 'tokens' | 'delta' | 'end'
  /** 이번 시도를 시작한 시각 (ms) */
  startedAt: number
  /** 몇 번째 시도인지. 1부터 센다 */
  attempt: number
  text?: string
  /** kind가 tokens일 때의 누적 생각 토큰 수 */
  count?: number
}

/** 주간/월간 자유 텍스트 요약. key 예: "2026-W29", "2026-07" */
export interface PeriodSummary {
  key: string
  kind: 'week' | 'month'
  /** 구간 자체의 시작/끝 (KST, inclusive). 부분의 반영 범위와는 다르다 */
  start: string
  end: string
  /** 제목. 날짜별 헤드라인만 보고 만든 한 줄 */
  overview: PeriodPart | null
  /** 내용. 날짜별 항목만 보고 만든 상세 */
  detail: PeriodPart | null
}

/**
 * 활동일 목록을 어디서 얻었는지.
 *
 * 캐시가 조용히 동작하면 화면의 목록이 원본과 맞는지 확인할 방법이 없다.
 * 몇 일치를 저장된 것에서 읽었고 몇 일치를 원본에서 읽었는지 그대로 알린다.
 */
export interface ActivityCache {
  /** 저장된 인덱스에서 읽은 지난 날짜 수 */
  cachedDays: number
  /** 이번에 원본 로그를 훑어 판정한 날짜 수 (오늘은 늘 여기 든다) */
  scannedDays: number
  /**
   * 아직 판정하지 않고 넘긴 날짜 수.
   * 화면이 목록을 먼저 그리는 1차 조회에서만 0이 아니다. 0이 아니면 뒤이어
   * 2차 조회가 와야 목록이 완성된다.
   */
  pendingDays: number
  /** 쓴 인덱스 중 가장 오래된 것을 만든 시각 (ISO). 인덱스를 안 썼으면 null */
  builtAt: string | null
}

/** 임의 구간(주/월 공용)의 활동 현황. end는 오늘 이후로 넘어가지 않게 잘린다. */
export interface RangeStatus {
  start: string
  end: string
  /** 활동이 있는 KST 날짜 목록 */
  activeDays: string[]
  /** 요약 캐시가 있는 날짜 목록 (활동 없는 날 센티널은 제외) */
  summarizedDays: string[]
  /** 새 요약을 만들었지만 기존 요약을 덮지 않고 비교를 기다리는 날짜 */
  candidateDays: string[]
}

export interface ClaudeInfo {
  path: string
  version: string
  /**
   * CLI 설정에 박힌 기본 모델 (예: claude-fable-5). 읽지 못하면 null.
   * '기본 모델'로 두면 무엇이 쓰이는지 화면에서 알 수 없어 함께 내려준다.
   */
  defaultModel?: string | null
}

export type BackfillPhase = 'scan' | 'summarize' | 'idle'

export interface BackfillProgress {
  done: number
  total: number
  currentDate: string | null
  phase: BackfillPhase
}

export interface PipelineError {
  scope: 'day' | 'period' | 'claude'
  date?: string
  message: string
  retryable: boolean
}

/**
 * 자동 실행 한 번의 결과.
 *
 * 성공은 조용하고 실패는 그 순간 창을 놓치면 흔적이 없었다. 매일 도는 일이 제대로
 * 도는지 알려면 결과가 남아야 한다.
 */
export interface SchedulerRun {
  /** 시작 시각 (ISO) */
  at: string
  /**
   * 실행한 날 (KST). 하루 한 번만 돌게 하는 기준이다.
   * 요약 대상(date)과 다를 수 있어 따로 둔다. 어제치를 요약해도 '오늘 실행했다'가
   * 남아야 같은 날 다시 돌지 않는다.
   */
  ranOn: string
  /** 요약 대상 날짜 (KST, YYYY-MM-DD) */
  date: string
  /**
   * ok: 요약 생성 / empty: 활동 없음 / skipped: 사용자가 건너뛰기 / error: 실패.
   * empty 를 ok 와 가르는 이유는, 활동이 없어 요약이 비는 것과 실패해서 없는 것이
   * 화면에서 같아 보이면 안 되기 때문이다.
   */
  outcome: 'ok' | 'empty' | 'skipped' | 'error'
  /** 걸린 시간(ms). 실패면 거기까지 */
  ms: number
  /** outcome 이 error 일 때만 */
  error?: string
}

export const IPC = {
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  promptsDefaults: 'prompts:defaults',
  claudeDetect: 'claude:detect',
  claudeTest: 'claude:test',
  rangeList: 'range:list',
  rangeBackfill: 'range:backfill',
  dayGenerate: 'day:generate',
  dayGetDigest: 'day:getDigest',
  dayResolveCandidate: 'day:resolveCandidate',
  periodGet: 'period:get',
  periodGenerate: 'period:generate',
  periodStream: 'period:stream',
  backfillCancel: 'backfill:cancel',
  clipboardWrite: 'clipboard:write',
  appGetVersion: 'app:getVersion',
  schedulerHistory: 'scheduler:history',
  windowPinGet: 'window:pinGet',
  windowPinSet: 'window:pinSet',
  authGet: 'auth:get',
  busyGet: 'busy:get',
  // main → renderer push
  backfillProgress: 'backfill:progress',
  pipelineError: 'pipeline:error',
  dayUpdated: 'day:updated',
  authState: 'auth:state',
  busyState: 'busy:state',
  dayStream: 'day:stream'
} as const

export interface PeriodRequest {
  kind: 'week' | 'month'
  /** "2026-W29" 또는 "2026-07" */
  key: string
}

/** preload가 contextBridge로 노출하고 렌더러가 사용하는 API 표면 */
export interface WorklogApi {
  /** 'win32' | 'darwin' 등. 플랫폼별 안내 문구 분기에 쓴다 */
  readonly platform: string
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  getDefaultPrompts(): Promise<PromptTemplates>
  detectClaude(): Promise<ClaudeInfo>
  testClaude(path: string): Promise<ClaudeInfo>
  /** 구간의 날짜별 요약 목록 (캐시만 조회, 생성 안 함) + 활동 여부 */
  /**
   * @param opts.indexOnly 원본을 읽지 않고 아는 것만 즉시 준다. 목록을 먼저 그리고
   *   오늘치만 뒤이어 채우기 위한 1차 조회다.
   */
  listRange(
    start: string,
    end: string,
    opts?: { indexOnly?: boolean }
  ): Promise<{
    status: RangeStatus
    summaries: DaySummary[]
    /** 비교를 기다리는 새 요약. 기존 요약을 덮지 않고 따로 둔 것이다 */
    candidates: DaySummary[]
    cache: ActivityCache
  }>
  /**
   * 구간의 미요약 활동일을 하나씩 순차 생성한다. 조합은 하지 않는다.
   * 진행률은 onBackfillProgress로 오고 cancelBackfill로 중단할 수 있다.
   */
  /** force 면 이미 있는 요약까지 다시 만든다. 취소하면 null */
  backfillRange(start: string, end: string, force?: boolean): Promise<RangeStatus | null>
  /**
   * 특정 날짜 요약 생성 (force면 캐시 무시).
   * 지난 날짜에 요약이 이미 있으면 덮지 않고 비교 대기로 둔다.
   * 그때 돌려주는 것은 기존 요약이다.
   */
  generateDay(date: string, force?: boolean): Promise<DaySummary>
  /** 비교 대기 중인 새 요약을 쓸지(use) 기존 것을 남길지(keep) 정한다. 남는 요약을 돌려준다 */
  resolveCandidate(date: string, choice: 'use' | 'keep'): Promise<DaySummary>
  /**
   * 원본 추출 내역. AI 호출 없이 로컬 로그 파싱만으로 만든다 (토큰 소모 0).
   * 기본은 캐시 우선이며, force=true면 원본 로그를 다시 스캔한다.
   *
   * state는 이것이 어디서 왔는지다. 화면이 builtAt을 보고 짐작하면
   * main의 판정 규칙이 바뀔 때 조용히 어긋난다.
   * - cached: 읽은 소스 로그 파일이 그대로여서 캐시를 썼다. 다시 읽어도 같다
   * - scanned: 그렇지 않아 방금 원본을 읽었다
   */
  getDayDigest(
    date: string,
    force?: boolean
  ): Promise<{ digest: DayDigest; state: 'scanned' | 'cached' }>
  getPeriod(key: string): Promise<PeriodSummary | null>
  /** 주간/월간 요약 생성. 지금까지 요약된 날짜만 묶는다 (claude 1회) */
  generatePeriod(req: PeriodRequest, part: PeriodPartKind): Promise<PeriodSummary>
  /**
   * 기간 요약이 만들어지는 동안 글 조각을 받는다.
   * reset은 재시도로 처음부터 다시 쓴다는 뜻이므로 받아둔 글을 버려야 한다.
   */
  onPeriodStream(cb: (e: PeriodStreamEvent) => void): () => void
  /**
   * 일별 요약이 만들어지는 동안의 소식을 받는다.
   * 누른 날짜뿐 아니라 전체 정리와 자동 실행이 만드는 날짜도 온다.
   */
  onDayStream(cb: (e: DayStreamEvent) => void): () => void
  cancelBackfill(): Promise<void>
  copyToClipboard(text: string): Promise<void>
  /** 창 고정 여부. 고정 중에는 포커스를 잃어도 창이 닫히지 않는다 */
  getWindowPinned(): Promise<boolean>
  /** claude 로그인이 풀렸는가. 창을 열 때 한 번 읽고, 이후는 onAuthState로 받는다 */
  getAuthFailed(): Promise<boolean>
  /**
   * main에서 긴 작업(전체 정리, 기간 요약)이 도는가.
   *
   * 화면이 든 플래그로는 알 수 없다. 요약 탭은 탭을 옮기면 언마운트돼 진행 중이라는
   * 사실을 잃는다. 돌아왔을 때 잠금을 되살리려면 main에게 물어야 한다.
   */
  getLongRunning(): Promise<boolean>
  setWindowPinned(pinned: boolean): Promise<boolean>
  /** 이 앱의 버전. 자동 업데이트가 없으므로 사용자가 스스로 최신인지 알아야 한다 */
  getAppVersion(): Promise<string>
  /** 자동 실행 이력 (최신순) */
  getSchedulerHistory(): Promise<SchedulerRun[]>
  onBackfillProgress(cb: (p: BackfillProgress) => void): () => void
  onPipelineError(cb: (e: PipelineError) => void): () => void
  /** 자동실행 등으로 main이 요약을 갱신했을 때 */
  onDayUpdated(cb: (s: DaySummary) => void): () => void
  onAuthState(cb: (failed: boolean) => void): () => void
  onLongRunning(cb: (running: boolean) => void): () => void
}
