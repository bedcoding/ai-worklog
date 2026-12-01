import { app, clipboard, dialog, ipcMain, type BrowserWindow } from 'electron'
import {
  IPC,
  type BackfillProgress,
  type PeriodPartKind,
  type PeriodRequest,
  type Settings
} from '@shared/types'
import { isAuthFailed, onAuthStateChange } from './auth-state'
import { claudeDefaultModel, claudeVersion, locateClaude } from './claude/locate'
import {
  backfillRange,
  ensureDayDigest,
  ensureDaySummary,
  ensurePeriodPart,
  getCachedDaySummary,
  getCachedPeriod,
  getDayCandidate,
  getRangeStatus,
  resolveCandidate,
  setDayStreamListener
} from './pipeline/summarizer'
import { cancelBackfill, resetCancel, type ProgressFn } from './pipeline/queue'
import { DEFAULT_PROMPTS } from './prompts'
import { reschedule, getSchedulerHistory } from './scheduler'
import { getSettings, getSettingsForEdit, setSettings } from './settings'

/**
 * 창 고정. 고정 중에는 포커스를 잃어도 창을 숨기지 않는다.
 * 고정하면 항상 위에 두는 것까지 함께 해야 의미가 있다. skipTaskbar 창이라
 * 다른 창에 가려지면 작업표시줄 버튼도 Alt+Tab도 없어 되찾을 방법이 없다.
 * 세션 한정 상태다(앱을 다시 켜면 해제). 켜 둔 걸 잊은 채 재시작하면 혼란스럽기 때문.
 */
let windowPinned = false
export const isWindowPinned = (): boolean => windowPinned

export function setWindowPinned(win: BrowserWindow | null, pinned: boolean): boolean {
  windowPinned = pinned
  win?.setAlwaysOnTop(pinned)
  return windowPinned
}

/** 기간 생성은 전역 취소 플래그를 쓰므로 한 번에 하나만 실행한다 */
let longRunning = false
/** 이 상태를 화면에도 알린다. 창이 없으면 알릴 곳이 없으므로 null로 둔다 */
let pushBusy: ((v: boolean) => void) | null = null

/**
 * 긴 작업이 도는지를 한 곳에서 바꾸고 화면에 알린다.
 *
 * 화면이 스스로 아는 것만으로는 부족하다. 요약 탭은 설정 탭으로 옮기면 언마운트돼
 * 진행 중이라는 사실을 잃어버리고, 돌아오면 잠겨 있어야 할 버튼이 풀려 있다.
 * 그 버튼을 누르면 '다른 요약이 생성 중입니다'로 거부당한다. 실제로 겪은 경로다.
 */
function setLongRunning(v: boolean): void {
  if (longRunning === v) return
  longRunning = v
  pushBusy?.(v)
}

export function isLongRunning(): boolean {
  return longRunning
}

export function registerIpc(getWindow: () => BrowserWindow | null): void {
  const push = (channel: string, payload: unknown): void => {
    getWindow()?.webContents.send(channel, payload)
  }
  pushBusy = (v: boolean) => push(IPC.busyState, v)
  const progress: ProgressFn = (p: BackfillProgress) => push(IPC.backfillProgress, p)
  const progressIdle = (): void =>
    progress({ done: 0, total: 0, currentDate: null, phase: 'idle' })
  // 날짜 요약은 누른 것, 전체 정리, 자동 실행 어디서 시작했든 같은 곳으로 흘린다
  setDayStreamListener((e) => push(IPC.dayStream, e))

  // 편집용. 읽지 못하면 기본값 대신 실패한다 (기본값 스냅샷이 되돌아와 실제 설정을 덮는다)
  ipcMain.handle(IPC.settingsGet, () => getSettingsForEdit())
  ipcMain.handle(IPC.settingsSet, async (_e, patch: Partial<Settings>) => {
    const s = await setSettings(patch)
    void reschedule()
    return s
  })
  ipcMain.handle(IPC.promptsDefaults, () => DEFAULT_PROMPTS)

  ipcMain.handle(IPC.claudeDetect, async () => {
    const s = await getSettings()
    const path = await locateClaude(s.claudePath)
    return {
      path,
      version: await claudeVersion(path),
      defaultModel: await claudeDefaultModel()
    }
  })
  ipcMain.handle(IPC.claudeTest, async (_e, path: string) => {
    // locateClaude를 거쳐야 셰임(.cmd/.ps1/확장자없음)이 실제 .exe로 해석된다.
    // 그러지 않으면 설정 탭 placeholder가 안내하는 claude.cmd로 '연결 테스트'를 누를 때
    // 항상 spawn EINVAL로 실패한다.
    const p = await locateClaude(path.trim() || null)
    return {
      path: p,
      version: await claudeVersion(p),
      defaultModel: await claudeDefaultModel()
    }
  })

  ipcMain.handle(
    IPC.rangeList,
    async (_e, start: string, end: string, opts?: { indexOnly?: boolean }) => {
      const { status, cache } = await getRangeStatus(start, end, opts ?? {})
      const summaries = []
      for (const d of status.activeDays) {
        const s = await getCachedDaySummary(d)
        if (s) summaries.push(s)
      }
      const candidates = []
      for (const d of status.candidateDays) {
        const c = await getDayCandidate(d)
        if (c) candidates.push(c)
      }
      return { status, summaries, candidates, cache }
    }
  )
  // 날짜 수만큼 claude를 부르는 유일한 경로다. 기간 요약과 취소 플래그를 공유한다.
  ipcMain.handle(IPC.rangeBackfill, async (_e, start: string, end: string, force?: boolean) => {
    // 되돌릴 수 없고 날짜 수만큼 claude 를 부른다. 누른 것이 맞는지 한 번 묻는다
    if (force) {
      const { response } = await dialog.showMessageBox({
        type: 'warning',
        title: 'WorkLog',
        message: '이 기간의 요약을 모두 다시 만들까요?',
        detail:
          '날짜 수만큼 claude를 부릅니다.\n이미 요약이 있는 날짜는 덮어쓰지 않고, 새 요약과 비교해 고를 수 있게 둡니다.',
        buttons: ['다시 만들기', '취소'],
        defaultId: 1,
        cancelId: 1
      })
      if (response !== 0) return null
    }
    if (longRunning) throw new Error('다른 요약이 끝난 뒤 다시 시도하세요.')
    setLongRunning(true)
    resetCancel()
    try {
      return await backfillRange(start, end, progress, force)
    } finally {
      setLongRunning(false)
      progressIdle()
    }
  })
  // 일별 생성은 취소 대상이 아니므로 전역 취소 플래그를 건드리지 않는다
  ipcMain.handle(IPC.dayGenerate, (_e, date: string, force?: boolean) =>
    ensureDaySummary(date, { force })
  )
  ipcMain.handle(IPC.dayResolveCandidate, (_e, date: string, choice: 'use' | 'keep') =>
    resolveCandidate(date, choice === 'use' ? 'use' : 'keep')
  )
  // 캐시가 확실히 최신일 때만 그것을 쓰고, 아니면 그 자리에서 다시 읽는다.
  // 낡은 것을 주고 사용자가 '새로고침'을 누르게 두지 않는다.
  ipcMain.handle(IPC.dayGetDigest, (_e, date: string, force?: boolean) =>
    ensureDayDigest(date, { force })
  )

  ipcMain.handle(IPC.periodGet, (_e, key: string) => getCachedPeriod(key))
  // 이미 만들어 둔 일별 요약을 묶기만 한다 (claude 1회).
  // 미요약 날짜는 빼고 묶는다.
  ipcMain.handle(IPC.periodGenerate, async (_e, req: PeriodRequest, part: PeriodPartKind) => {
    if (longRunning) throw new Error('다른 요약이 끝난 뒤 다시 시도하세요.')
    setLongRunning(true)
    try {
      return await ensurePeriodPart(req, part, (e) =>
        push(IPC.periodStream, {
          part,
          kind: e.kind,
          text: e.kind === 'thinking' || e.kind === 'delta' ? e.text : undefined,
          count: e.kind === 'tokens' ? e.count : undefined
        })
      )
    } finally {
      setLongRunning(false)
    }
  })

  ipcMain.handle(IPC.backfillCancel, () => cancelBackfill())
  // 윈도우 클립보드 텍스트 관례는 CRLF다. 캐시 JSON에 저장되는 값은 LF로 두고
  // (해시·비교 안정성) 클립보드 경계에서만 변환한다. 이미 CRLF인 문자열이 CRCRLF가 되지 않도록 /\r?\n/를 쓴다.
  ipcMain.handle(IPC.clipboardWrite, (_e, text: string) =>
    clipboard.writeText(process.platform === 'win32' ? text.replace(/\r?\n/g, '\r\n') : text)
  )
  ipcMain.handle(IPC.appGetVersion, () => app.getVersion())

  ipcMain.handle(IPC.schedulerHistory, () => getSchedulerHistory())

  ipcMain.handle(IPC.windowPinGet, () => isWindowPinned())
  ipcMain.handle(IPC.windowPinSet, (_e, pinned: boolean) =>
    setWindowPinned(getWindow(), pinned)
  )
  ipcMain.handle(IPC.authGet, () => isAuthFailed())
  ipcMain.handle(IPC.busyGet, () => longRunning)

  // 창이 닫혀 있을 때 바뀐 것은 창을 열 때 getAuthFailed로 따라잡는다
  onAuthStateChange((failed) => push(IPC.authState, failed))
}
