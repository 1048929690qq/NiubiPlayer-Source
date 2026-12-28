import type { UpdateResult } from '../shared/api'
import { extra } from '../copy.extra'
import { describeUpdateError, readUpdatePrefs, writeUpdatePrefs, type UpdatePrefs } from './updates'

const LAST_CHECK_KEY = 'panda:update:lastCheck'
/** Automatic checks run at most once every 12 hours unless the user opens Settings and checks manually. */
const AUTO_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000

export interface UpdateCenterState {
  prefs: UpdatePrefs
  result?: UpdateResult
  checking: boolean
  error?: string
  lastCheckedAt?: number
}

let state: UpdateCenterState = { prefs: readUpdatePrefs(), checking: false }
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function readLastCheck(): number {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_CHECK_KEY) : null
    const value = raw ? Number(raw) : 0
    return Number.isFinite(value) ? value : 0
  } catch {
    return 0
  }
}

function writeLastCheck(at: number) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LAST_CHECK_KEY, String(at))
  } catch {
    /* ignore */
  }
}

export function getUpdateCenter(): UpdateCenterState {
  return state
}

export function subscribeUpdateCenter(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function updateCenterVersionForBadge(current: UpdateCenterState): string | undefined {
  return current.result?.status === 'available' ? current.result.version : undefined
}

export function setUpdatePrefs(patch: Partial<UpdatePrefs>): UpdatePrefs {
  const prefs = writeUpdatePrefs(patch)
  state = { ...state, prefs }
  emit()
  return prefs
}

export function setUpdateChecking(checking: boolean) {
  state = { ...state, checking }
  emit()
}

export function applyUpdateResult(result: UpdateResult) {
  const now = Date.now()
  writeLastCheck(now)
  state = { ...state, result, checking: false, error: undefined, lastCheckedAt: now }
  emit()
}

export function applyUpdateError(message: string) {
  const now = Date.now()
  writeLastCheck(now)
  state = { ...state, result: undefined, checking: false, error: message, lastCheckedAt: now }
  emit()
}

export function shouldAutoCheck(now = Date.now()): boolean {
  if (!readUpdatePrefs().autoCheck) return false
  const last = readLastCheck()
  return !last || now - last >= AUTO_CHECK_INTERVAL_MS
}

/** Quiet background check straight after launch; updates the settings red dot and the settings card. */
export async function runAutoUpdateCheck(): Promise<void> {
  const app = typeof window !== 'undefined' ? window.panda?.app : undefined
  if (!app || !shouldAutoCheck() || state.checking) return
  state = { ...state, prefs: readUpdatePrefs(), checking: true }
  emit()
  try {
    const result = await app.checkUpdate()
    applyUpdateResult(result)
  } catch {
    // Automatic checks fail quietly; only manual checks surface an error in Settings.
    writeLastCheck(Date.now())
    state = { ...state, checking: false }
    emit()
  }
}

/** Manual check triggered from Settings: ignores the 12h throttle and always reports back. */
export async function checkForUpdatesNow(): Promise<UpdateResult> {
  const app = typeof window !== 'undefined' ? window.panda?.app : undefined
  if (!app) throw new Error('unavailable')
  state = { ...state, prefs: readUpdatePrefs(), checking: true, error: undefined }
  emit()
  try {
    const result = await app.checkUpdate()
    applyUpdateResult(result)
    return result
  } catch (error) {
    // Keep only the short reason for the card; callers toast the full message from the thrown error.
    applyUpdateError(describeUpdateError(error) || extra.updateFailed)
    throw error
  }
}

export function clearUpdateResult() {
  state = { ...state, result: undefined, error: undefined }
  emit()
}