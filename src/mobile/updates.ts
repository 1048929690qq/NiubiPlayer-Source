import { fmt } from '../contract/copy'
import { extra } from '../copy.extra'
import type { AppNotice, MobilePlatform, UpdateDownloadProgress, UpdateResult } from '../shared/api'
import { getNativeConfigSync, nativeAction, proxyFetch, type NativeHostConfig, type ProxyFetchOptions, type ProxyFetchResult } from './native-bridge'

/** Public update repository of 牛逼播放器 that hosts the Android APK releases. */
const UPDATE_REPO_SLUG = '1048929690qq/NiubiPlayer'
export const RELEASES_PAGE = `https://github.com/${UPDATE_REPO_SLUG}/releases/latest`
const REPOSITORY = `https://github.com/${UPDATE_REPO_SLUG}`
const RELEASES_API = `https://api.github.com/repos/${UPDATE_REPO_SLUG}/releases`
const RELEASES_API_ORIGIN = 'https://api.github.com'
/**
 * Unauthenticated GitHub API calls are limited to 60 requests per hour per IP, which shared
 * networks exhaust quickly. When that happens the update check falls back to the version manifest
 * (`update.json`, refreshed on every release by scripts/publish-android-update.mjs) on CDNs.
 */
const MANIFEST_MIRRORS = [
  `https://cdn.jsdelivr.net/gh/${UPDATE_REPO_SLUG}@main/update.json`,
  `https://raw.githubusercontent.com/${UPDATE_REPO_SLUG}/main/update.json`,
]
const PAGE_SIZE = 30
const MAX_PAGES = 5
const MAX_NOTES_LENGTH = 1200
const RELEASE_TAG = /^[a-z0-9][a-z0-9._-]{0,127}$/i
const VERSION = /^v?(\d{1,6}\.\d{1,6}\.\d{1,6})$/
// Release assets published for the renamed player (and the legacy desktop-branded builds) are both accepted.
const ANDROID_APK = /^(?:牛逼播放器|NiubiPlayer|NiuBi|Niubi)[-_]?Android-(\d{1,6}\.\d{1,6}\.\d{1,6})\.apk$/i
const IOS_IPA = /^Panda-iOS-(\d{1,6}\.\d{1,6}\.\d{1,6})-unsigned\.ipa$/
const ASSET_DIGEST = /^sha256:([0-9a-f]{64})$/i
const SHA256_HEX = /^[0-9a-f]{64}$/i
const POLL_INTERVAL_MS = 150
const MAX_DOWNLOAD_POLL_MS = 10 * 60 * 1000
const MAX_POLL_ERRORS = 5
const PREFS_KEY = 'panda:update:prefs'

export interface UpdatePrefs {
  /** Check for a new version quietly when the app opens (at most once every 12 hours). */
  autoCheck: boolean
  /** Empty string = built-in GitHub Releases feed; otherwise a HTTPS manifest or GitHub-style releases URL. */
  source: string
}

export function readUpdatePrefs(): UpdatePrefs {
  const fallback: UpdatePrefs = { autoCheck: true, source: '' }
  try {
    if (typeof localStorage === 'undefined') return fallback
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<UpdatePrefs>
    return {
      autoCheck: typeof parsed.autoCheck === 'boolean' ? parsed.autoCheck : true,
      source: typeof parsed.source === 'string' ? parsed.source.trim() : '',
    }
  } catch {
    return fallback
  }
}

export function writeUpdatePrefs(patch: Partial<UpdatePrefs>): UpdatePrefs {
  const next = { ...readUpdatePrefs(), ...patch }
  next.source = next.source.trim()
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(PREFS_KEY, JSON.stringify(next))
  } catch {
    /* Storage may be unavailable in private contexts. */
  }
  return next
}

/** Validates a user-entered update source. Empty input restores the built-in GitHub feed. */
export function normalizeUpdateSource(raw: string): string {
  const value = raw.trim()
  if (!value) return ''
  const url = new URL(value)
  if (url.protocol !== 'https:') throw new Error(extra.updateSourceHttps)
  return url.toString()
}

export function updateSourceLabel(source: string): string {
  if (!source) return extra.updateSourceDefault
  try {
    const url = new URL(source)
    return `${url.host}${url.pathname === '/' ? '' : url.pathname}`.slice(0, 48)
  } catch {
    return source.slice(0, 48)
  }
}

interface GitHubReleaseAsset {
  name?: string
  state?: string
  size?: number
  digest?: string | null
  sha256?: string | null
  browser_download_url?: string
}

interface GitHubRelease {
  tag_name?: string
  name?: string
  draft?: boolean
  prerelease?: boolean
  html_url?: string
  body?: string | null
  published_at?: string | null
  assets?: GitHubReleaseAsset[]
}

export interface MobileUpdateAsset {
  version: string
  name: string
  url: string
  size: number
  sha256?: string
  releaseUrl: string
  notes?: string
  publishedAt?: string
}

interface NativeUpdateStatus {
  status?: string
  name?: string
  transferred?: number
  total?: number
  error?: string
}

export interface MobileUpdaterDeps {
  getConfig?: () => NativeHostConfig
  fetchUpstream?: (url: string, options?: ProxyFetchOptions) => Promise<ProxyFetchResult>
  localFetch?: typeof fetch
  openUrl?: (url: string) => Promise<void>
  pollIntervalMs?: number
  sleep?: (ms: number) => Promise<void>
}

export interface MobileUpdaterController {
  checkUpdate: () => Promise<UpdateResult>
  downloadUpdate: (onProgress?: (progress: UpdateDownloadProgress) => void) => Promise<boolean>
  cancelUpdate: () => Promise<void>
  installUpdate: (emitNotice?: (notice: AppNotice) => void) => Promise<void>
  openReleases: () => Promise<void>
}

export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map(n => Number.parseInt(n, 10) || 0)
  const pb = b.replace(/^v/i, '').split('.').map(n => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

export function matchMobileAssetVersion(name: string, platform: MobilePlatform): string | undefined {
  const pattern = platform === 'android' ? ANDROID_APK : IOS_IPA
  return name.match(pattern)?.[1]
}

function isReleaseTag(tag: string | undefined): tag is string {
  return typeof tag === 'string' && RELEASE_TAG.test(tag)
}

function isHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  try {
    return new URL(raw).protocol === 'https:'
  } catch {
    return false
  }
}

/** Compares two URLs after decoding percent-escapes so Chinese asset names match either form. */
function sameUrl(a: string, b: string): boolean {
  const decode = (value: string) => {
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }
  return decode(a) === decode(b)
}

function releasePageUrl(release: GitHubRelease, tag: string): string {
  const prefix = `${REPOSITORY}/releases/tag/`
  if (typeof release.html_url === 'string' && release.html_url.startsWith(prefix)) {
    return release.html_url
  }
  return `${prefix}${encodeURIComponent(tag)}`
}

function assetSha256(asset: GitHubReleaseAsset): string | undefined {
  if (typeof asset.digest === 'string') {
    const matched = asset.digest.match(ASSET_DIGEST)?.[1]
    if (matched) return matched.toLowerCase()
  }
  if (typeof asset.sha256 === 'string') {
    const raw = asset.sha256.trim().replace(/^sha256:/i, '')
    if (SHA256_HEX.test(raw)) return raw.toLowerCase()
  }
  return undefined
}

function selectHighestAsset(
  releases: readonly GitHubRelease[],
  platform: MobilePlatform,
  current: MobileUpdateAsset | undefined,
  strictRepository: boolean,
): MobileUpdateAsset | undefined {
  let best = current
  for (const release of releases) {
    if (!release || typeof release !== 'object') continue
    if (release.draft === true || release.prerelease === true) continue
    const tag = release.tag_name
    if (strictRepository && !isReleaseTag(tag)) continue
    const releaseTag = typeof tag === 'string' && RELEASE_TAG.test(tag) ? tag : ''
    const assets = Array.isArray(release.assets) ? release.assets : []
    for (const asset of assets) {
      if (!asset || typeof asset !== 'object') continue
      if (asset.state !== undefined && asset.state !== 'uploaded') continue
      if (typeof asset.name !== 'string') continue
      const size = typeof asset.size === 'number' && Number.isSafeInteger(asset.size) && asset.size > 0 ? asset.size : 0
      if (strictRepository && size <= 0) continue
      const version = matchMobileAssetVersion(asset.name, platform)
      if (!version) continue
      let downloadUrl: string | undefined
      if (strictRepository) {
        if (!releaseTag) continue
        const expectedUrl = `${REPOSITORY}/releases/download/${releaseTag}/${asset.name}`
        // Asset names contain Chinese characters, so GitHub returns a percent-encoded download URL.
        if (typeof asset.browser_download_url !== 'string' || !sameUrl(asset.browser_download_url, expectedUrl)) continue
        downloadUrl = asset.browser_download_url
      } else {
        if (!isHttpsUrl(asset.browser_download_url)) continue
        downloadUrl = asset.browser_download_url
      }
      const sha256 = assetSha256(asset)
      if (best && compareVersions(version, best.version) <= 0) continue
      best = {
        version,
        name: asset.name,
        url: downloadUrl,
        size,
        sha256,
        releaseUrl: releaseTag ? releasePageUrl(release, releaseTag) : (isHttpsUrl(release.html_url) ? release.html_url : RELEASES_PAGE),
        notes: typeof release.body === 'string' ? release.body.trim().slice(0, MAX_NOTES_LENGTH) || undefined : undefined,
        publishedAt: typeof release.published_at === 'string' ? release.published_at : undefined,
      }
    }
  }
  return best
}

/** Parses a simple custom manifest: {version, url, size?, sha256, notes?, publishedAt?, releaseUrl?}. */
function parseManifest(parsed: unknown): MobileUpdateAsset | undefined {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const obj = parsed as Record<string, unknown>
  const version = typeof obj.version === 'string' ? obj.version.trim().match(VERSION)?.[1] : undefined
  const url = isHttpsUrl(obj.url) ? obj.url : undefined
  if (!version || !url) return undefined
  const shaRaw = typeof obj.sha256 === 'string' ? obj.sha256 : typeof obj.digest === 'string' ? obj.digest : ''
  const sha256 = shaRaw.trim().replace(/^sha256:/i, '')
  const size = typeof obj.size === 'number' && Number.isFinite(obj.size) && obj.size > 0 ? Math.floor(obj.size) : 0
  let name = `NiubiPlayer-Android-${version}.apk`
  try {
    const segment = new URL(url).pathname.split('/').filter(Boolean).pop()
    if (segment) name = decodeURIComponent(segment)
  } catch {
    /* keep default name */
  }
  return {
    version,
    name,
    url,
    size,
    sha256: SHA256_HEX.test(sha256) ? sha256.toLowerCase() : undefined,
    releaseUrl: isHttpsUrl(obj.releaseUrl) ? obj.releaseUrl : RELEASES_PAGE,
    notes: typeof obj.notes === 'string' ? obj.notes.trim().slice(0, MAX_NOTES_LENGTH) || undefined : undefined,
    publishedAt: typeof obj.publishedAt === 'string' ? obj.publishedAt : undefined,
  }
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** Turns low-level transport/parse failures into a short, readable reason shown in Settings. */
export function describeUpdateError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  let message = raw.trim()
  if (!message) return ''
  const prefix = fmt(extra.updateFailedReason, { reason: '' })
  if (message.startsWith(prefix)) message = message.slice(prefix.length).trim()
  const http = /^HTTP (\d{3})$/i.exec(message)
  if (http) return fmt(extra.updateErrHttp, { code: http[1] })
  if (/timeout|timed out|ETIMEDOUT/i.test(message)) return extra.updateErrTimeout
  if (/invalid release payload|invalid manifest|invalid version|json|unexpected token|unexpected end|origin/i.test(message)) return extra.updateErrFormat
  if (/network|failed to fetch|connection|connect|resolve|dns|socket|closed|refused|unreachable|ssl|tls|certificate/i.test(message)) return extra.updateErrNetwork
  return message.length > 48 ? `${message.slice(0, 48)}…` : message
}

export function createMobileUpdater(deps: MobileUpdaterDeps = {}): MobileUpdaterController {
  const getConfig = deps.getConfig ?? getNativeConfigSync
  const fetchUpstream = deps.fetchUpstream ?? proxyFetch
  const localFetch = deps.localFetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))
  const openUrl = deps.openUrl ?? (async (url: string) => { await nativeAction('open-url', { url }) })
  const pollIntervalMs = deps.pollIntervalMs ?? POLL_INTERVAL_MS
  const sleep = deps.sleep ?? defaultSleep

  let pendingAsset: MobileUpdateAsset | undefined
  let latestReleaseUrl: string | undefined

  const fetchJson = async (url: string, config: { accept: string; agent: string; expectOrigin?: string; timeoutMs?: number }): Promise<unknown> => {
    let lastError: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        // no-cache: manual checks must resolve straight to the newest release, never a CDN-cached older manifest.
        const res = await fetchUpstream(url, { headers: { Accept: config.accept, 'User-Agent': config.agent, 'Cache-Control': 'no-cache', Pragma: 'no-cache' }, timeoutMs: config.timeoutMs ?? 8500 })
        if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)
        if (config.expectOrigin && new URL(res.url).origin !== config.expectOrigin) throw new Error('Unexpected response origin')
        return JSON.parse(res.text) as unknown
      } catch (err) {
        lastError = err
        if (attempt === 0) await sleep(300)
      }
    }
    throw lastError instanceof Error ? lastError : new Error(extra.updateFailed)
  }

  const fetchDefaultReleases = async (version: string): Promise<MobileUpdateAsset | undefined> => {
    let latest: MobileUpdateAsset | undefined
    for (let page = 1; page <= MAX_PAGES; page++) {
      const url = `${RELEASES_API}?per_page=${PAGE_SIZE}&page=${page}`
      const parsed = await fetchJson(url, {
        accept: 'application/vnd.github+json',
        agent: `NiubiPlayer/${version}`,
        expectOrigin: RELEASES_API_ORIGIN,
      })
      if (!Array.isArray(parsed)) throw new Error('Invalid release payload')
      latest = selectHighestAsset(parsed as GitHubRelease[], getConfig().platform, latest, true)
      if (parsed.length < PAGE_SIZE) break
    }
    return latest
  }

  const fetchCustomFeed = async (source: string, version: string): Promise<MobileUpdateAsset | undefined> => {
    const parsed = await fetchJson(source, {
      accept: 'application/json, application/vnd.github+json',
      agent: `NiubiPlayer/${version}`,
    })
    if (Array.isArray(parsed)) return selectHighestAsset(parsed as GitHubRelease[], getConfig().platform, undefined, false)
    return parseManifest(parsed)
  }

  const fetchDefaultManifest = async (version: string): Promise<MobileUpdateAsset | undefined> => {
    const results = await Promise.all(MANIFEST_MIRRORS.map(async url => {
      try {
        const parsed = await fetchJson(url, { accept: 'application/json', agent: `NiubiPlayer/${version}`, timeoutMs: 6000 })
        const asset = parseManifest(parsed)
        // The APK must carry a digest so the native installer can verify it before installing.
        return asset?.sha256 ? asset : undefined
      } catch {
        return undefined
      }
    }))
    // Mirrors refresh at different speeds; the newest publishedAt wins so a lagging CDN cannot hide a release.
    let best: MobileUpdateAsset | undefined
    for (const asset of results) {
      if (!asset) continue
      if (!best) {
        best = asset
        continue
      }
      const candidate = asset.publishedAt ? Date.parse(asset.publishedAt) : Number.NaN
      const incumbent = best.publishedAt ? Date.parse(best.publishedAt) : Number.NaN
      if (Number.isFinite(candidate) && (!Number.isFinite(incumbent) || candidate > incumbent)) best = asset
    }
    return best
  }

  const checkUpdate = async (): Promise<UpdateResult> => {
    const cfg = getConfig()
    const prefs = readUpdatePrefs()
    let latest: MobileUpdateAsset | undefined
    try {
      if (prefs.source) {
        latest = await fetchCustomFeed(prefs.source, cfg.version)
      } else {
        try {
          latest = await fetchDefaultReleases(cfg.version)
        } catch (apiError) {
          latest = await fetchDefaultManifest(cfg.version)
          if (latest === undefined) throw apiError
        }
      }
    } catch (error) {
      const reason = describeUpdateError(error)
      throw new Error(reason ? fmt(extra.updateFailedReason, { reason }) : extra.updateFailed)
    }

    if (!latest) {
      pendingAsset = undefined
      latestReleaseUrl = prefs.source || undefined
      return { status: 'unpublished' }
    }

    latestReleaseUrl = latest.releaseUrl
    if (compareVersions(latest.version, cfg.version) > 0) {
      pendingAsset = latest
      const canDownload = cfg.platform === 'android' ? Boolean(latest.sha256) : true
      return {
        status: 'available',
        version: latest.version,
        canOpenReleases: true,
        canDownload,
        ...(latest.notes ? { notes: latest.notes } : {}),
        ...(latest.size > 0 ? { size: latest.size } : {}),
        ...(latest.publishedAt ? { publishedAt: latest.publishedAt } : {}),
        releaseUrl: latest.releaseUrl,
      }
    }

    pendingAsset = undefined
    return { status: 'current', version: cfg.version, canOpenReleases: true, releaseUrl: latest.releaseUrl }
  }

  const downloadUpdate = async (onProgress?: (progress: UpdateDownloadProgress) => void): Promise<boolean> => {
    const cfg = getConfig()
    const asset = pendingAsset
    if (!asset) return false

    if (cfg.platform === 'ios' || cfg.platform === 'ipados') {
      await openUrl(asset.url)
      return false
    }

    if (!asset.sha256 || !cfg.token) {
      throw new Error(extra.updateDownloadFailed)
    }

    const startRes = await localFetch(`${cfg.origin}/__panda/update/download`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Panda-Token': cfg.token,
      },
      body: JSON.stringify({
        name: asset.name,
        version: asset.version,
        url: asset.url,
        size: asset.size,
        sha256: asset.sha256,
      }),
    })
    if (!startRes.ok) throw new Error(extra.updateDownloadFailed)

    const initial = (await startRes.json()) as NativeUpdateStatus
    const failure = (snapshot: NativeUpdateStatus) => new Error(snapshot.error ? `${extra.updateDownloadFailed}（${snapshot.error}）` : extra.updateDownloadFailed)
    const emitProgress = (snapshot: NativeUpdateStatus) => {
      const total = typeof snapshot.total === 'number' && snapshot.total > 0 ? snapshot.total : asset.size
      const transferred = typeof snapshot.transferred === 'number' && snapshot.transferred >= 0 ? Math.min(snapshot.transferred, total > 0 ? total : snapshot.transferred) : 0
      onProgress?.({ transferred, total })
    }

    if (initial.status === 'ready') {
      emitProgress({ transferred: asset.size, total: asset.size })
      return true
    }
    if (initial.status === 'error') throw failure(initial)
    emitProgress(initial)

    const deadline = Date.now() + MAX_DOWNLOAD_POLL_MS
    let lastTransferred = initial.transferred ?? -1
    let consecutiveErrors = 0

    while (Date.now() < deadline) {
      await sleep(pollIntervalMs)
      let snapshot: NativeUpdateStatus
      try {
        const res = await localFetch(`${cfg.origin}/__panda/update/status`, {
          headers: { 'X-Panda-Token': cfg.token },
          cache: 'no-store',
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        snapshot = (await res.json()) as NativeUpdateStatus
        consecutiveErrors = 0
      } catch {
        consecutiveErrors += 1
        if (consecutiveErrors >= MAX_POLL_ERRORS) throw new Error(extra.updateDownloadFailed)
        continue
      }

      if (snapshot.status === 'ready') {
        emitProgress({ transferred: asset.size, total: asset.size })
        return true
      }
      if (snapshot.status === 'error') throw failure(snapshot)
      if (snapshot.status === 'idle') throw new Error(extra.updateDownloadCancelled)
      const transferred = snapshot.transferred ?? 0
      if (transferred !== lastTransferred) {
        lastTransferred = transferred
        emitProgress(snapshot)
      }
    }

    throw new Error(extra.updateDownloadFailed)
  }

  const cancelUpdate = async (): Promise<void> => {
    const cfg = getConfig()
    if (cfg.platform !== 'android' || !cfg.token) return
    try {
      await localFetch(`${cfg.origin}/__panda/update/cancel`, {
        method: 'POST',
        headers: { 'X-Panda-Token': cfg.token },
      })
    } catch {
      /* Cancelling is best-effort; the next status poll reports the outcome. */
    }
  }

  const installUpdate = async (emitNotice?: (notice: AppNotice) => void): Promise<void> => {
    const cfg = getConfig()
    if (cfg.platform !== 'android') {
      if (pendingAsset?.url) await openUrl(pendingAsset.url)
      return
    }
    if (!cfg.token) throw new Error(extra.updateInstallFailed)

    const res = await localFetch(`${cfg.origin}/__panda/update/install`, {
      method: 'POST',
      headers: { 'X-Panda-Token': cfg.token },
    })
    let body: { status?: string; error?: string } = {}
    try {
      body = (await res.json()) as { status?: string; error?: string }
    } catch {
      /* ignore */
    }
    if (res.ok && body.status === 'launched') return
    if (res.ok && body.status === 'permission') {
      emitNotice?.({ code: 'UPDATE_INSTALL_PERMISSION', message: extra.updateInstallPermissionHint })
      return
    }
    throw new Error(body.error ? `${extra.updateInstallFailed}（${body.error}）` : extra.updateInstallFailed)
  }

  const openReleases = async (): Promise<void> => {
    await openUrl(latestReleaseUrl ?? RELEASES_PAGE)
  }

  return { checkUpdate, downloadUpdate, cancelUpdate, installUpdate, openReleases }
}