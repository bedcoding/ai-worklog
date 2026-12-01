import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type WorklogApi } from '../shared/types'

function subscribe<T>(channel: string) {
  return (cb: (payload: T) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: T): void => cb(payload)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  }
}

const api: WorklogApi = {
  platform: process.platform,
  getSettings: () => ipcRenderer.invoke(IPC.settingsGet),
  setSettings: (patch) => ipcRenderer.invoke(IPC.settingsSet, patch),
  getDefaultPrompts: () => ipcRenderer.invoke(IPC.promptsDefaults),
  detectClaude: () => ipcRenderer.invoke(IPC.claudeDetect),
  testClaude: (path) => ipcRenderer.invoke(IPC.claudeTest, path),
  listRange: (start, end, opts) => ipcRenderer.invoke(IPC.rangeList, start, end, opts),
  backfillRange: (start, end, force) => ipcRenderer.invoke(IPC.rangeBackfill, start, end, force),
  generateDay: (date, force) => ipcRenderer.invoke(IPC.dayGenerate, date, force),
  resolveCandidate: (date, choice) => ipcRenderer.invoke(IPC.dayResolveCandidate, date, choice),
  getDayDigest: (date, force) => ipcRenderer.invoke(IPC.dayGetDigest, date, force),
  getPeriod: (key) => ipcRenderer.invoke(IPC.periodGet, key),
  generatePeriod: (req, part) => ipcRenderer.invoke(IPC.periodGenerate, req, part),
  onPeriodStream: subscribe(IPC.periodStream),
  onDayStream: subscribe(IPC.dayStream),
  cancelBackfill: () => ipcRenderer.invoke(IPC.backfillCancel),
  copyToClipboard: (text) => ipcRenderer.invoke(IPC.clipboardWrite, text),
  getAppVersion: () => ipcRenderer.invoke(IPC.appGetVersion),
  getSchedulerHistory: () => ipcRenderer.invoke(IPC.schedulerHistory),
  getWindowPinned: () => ipcRenderer.invoke(IPC.windowPinGet),
  getAuthFailed: () => ipcRenderer.invoke(IPC.authGet),
  getLongRunning: () => ipcRenderer.invoke(IPC.busyGet),
  setWindowPinned: (pinned) => ipcRenderer.invoke(IPC.windowPinSet, pinned),
  onBackfillProgress: subscribe(IPC.backfillProgress),
  onPipelineError: subscribe(IPC.pipelineError),
  onDayUpdated: subscribe(IPC.dayUpdated),
  onAuthState: subscribe(IPC.authState),
  onLongRunning: subscribe(IPC.busyState)
}

contextBridge.exposeInMainWorld('api', api)
