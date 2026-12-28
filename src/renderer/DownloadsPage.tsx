import { useCallback, useEffect, useRef, useState } from 'react'
import type Hls from 'hls.js'
import type { DownloadAction, DownloadStatus, DownloadTask } from '../shared/api'
import { fmt, t } from '../contract/copy'
import { extra } from '../copy.extra'
import { EmptyState, Icon, MediaImage, Spinner } from './components'
import { back, go, useBackHandler } from './router'
import { errorText, useConfirm, useNotify } from './state'

const ACTIVE_STATUSES: readonly DownloadStatus[] = ['queued', 'downloading']
const POLL_MS = 1000

export function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1 }
  return `${size >= 100 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`
}

export function downloadPercent(task: DownloadTask): number {
  if (task.status === 'completed') return 100
  if (task.totalBytes > 0 && task.bytes > 0) return Math.max(0, Math.min(99, Math.round((task.bytes / task.totalBytes) * 100)))
  if (task.total > 0 && task.done > 0) return Math.max(0, Math.min(99, Math.round((task.done / task.total) * 100)))
  return 0
}

export function downloadEpisodeLine(task: Pick<DownloadTask, 'episode' | 'episodeTitle'>): string {
  const base = fmt(extra.downloadEpisode, { n: task.episode })
  return task.episodeTitle ? `${base} · ${task.episodeTitle}` : base
}

function statusText(task: DownloadTask): string {
  switch (task.status) {
    case 'queued': return extra.downloadStatusQueued
    case 'downloading': return extra.downloadStatusDownloading
    case 'paused': return extra.downloadStatusPaused
    case 'completed': return extra.downloadStatusCompleted
    case 'failed': return task.error ? `${extra.downloadStatusFailed} · ${task.error}` : extra.downloadStatusFailed
  }
}

function taskTotalBytes(tasks: readonly DownloadTask[]): number {
  return tasks.reduce((sum, task) => sum + (task.totalBytes > 0 ? task.totalBytes : task.bytes), 0)
}

/** Android 手机端「我的下载」：展示原生下载队列，支持暂停 / 继续 / 重试 / 删除与离线播放。 */
export function DownloadsPage() {
  const notify = useNotify()
  const confirm = useConfirm()
  const api = window.panda?.downloads
  const [tasks, setTasks] = useState<DownloadTask[]>()
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState<string>()
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  useBackHandler(true, () => back('/me'))

  const refresh = useCallback(async (silent = false) => {
    if (!api) { setTasks([]); return }
    try {
      const next = await api.list()
      if (!mounted.current) return
      setTasks(next)
      setError(undefined)
    } catch (err) {
      if (!mounted.current || silent) return
      setError(err)
    }
  }, [api])

  useEffect(() => { void refresh() }, [refresh])

  const hasActive = Boolean(tasks?.some(task => ACTIVE_STATUSES.includes(task.status)))
  useEffect(() => {
    if (!hasActive) return
    const timer = window.setInterval(() => { void refresh(true) }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [hasActive, refresh])

  const act = async (task: DownloadTask, action: DownloadAction) => {
    if (!api || busy) return
    if (action === 'delete' && !await confirm({ title: extra.downloadDeleteTitle, confirm: extra.downloadDelete, danger: true })) return
    setBusy(task.id)
    try {
      const next = await api.action(task.id, action)
      if (mounted.current) { setTasks(next); setError(undefined) }
      if (action === 'delete') notify(extra.downloadDeleted)
    } catch (err) {
      notify(errorText(err))
    } finally {
      if (mounted.current) setBusy(undefined)
    }
  }

  const summary = tasks?.length ? fmt(extra.downloadsSummary, { n: tasks.length, size: formatBytes(taskTotalBytes(tasks)) }) : extra.downloadNoTasks
  return <main className="page downloads-page">
    <header className="userscript-head downloads-head">
      <button type="button" className="userscript-back" aria-label={extra.downloadOfflineBack} onClick={() => back('/me')}><Icon name="chevron-left" /></button>
      <div className="userscript-head__text">
        <h1 className="userscript-title">{extra.downloadsTitle}</h1>
        <p className="userscript-sub">{tasks ? summary : ' '}</p>
      </div>
    </header>
    <div className="downloads-body">
      {!tasks && !error ? <div className="userscript-state"><Spinner /></div>
        : error ? <div className="userscript-state"><p>{errorText(error)}</p><button type="button" className="btn" onClick={() => { setError(undefined); void refresh() }}>{t.action.retry}</button></div>
          : !tasks?.length ? <EmptyState icon="download" text={extra.downloadsEmpty}>
            <p className="downloads-empty__hint">{extra.downloadsEmptyHint}</p>
            <button type="button" className="btn btn--primary btn--sm" onClick={() => back('/')}>{extra.downloadsGoWatch}</button>
          </EmptyState>
            : <ul className="dl-list">{tasks.map(task => <DownloadRow key={task.id} task={task} busy={busy === task.id} onAction={(item, action) => void act(item, action)} />)}</ul>}
    </div>
  </main>
}

function DownloadRow({ task, busy, onAction }: { task: DownloadTask; busy: boolean; onAction: (task: DownloadTask, action: DownloadAction) => void }) {
  const pct = downloadPercent(task)
  const canPlay = task.status === 'completed' && Boolean(task.playUrl)
  const meta = [downloadEpisodeLine(task), task.quality, task.format.toUpperCase()].filter(Boolean).join(' · ')
  const sizeText = task.status === 'completed'
    ? formatBytes(task.totalBytes > 0 ? task.totalBytes : task.bytes)
    : task.bytes > 0
      ? task.totalBytes > 0 ? `${formatBytes(task.bytes)} / ${formatBytes(task.totalBytes)}` : formatBytes(task.bytes)
      : extra.downloadSizeUnknown
  const openOffline = () => { if (canPlay) go(`/offline/${task.id}`) }
  return <li className="dl-card" data-status={task.status}>
    <button type="button" className="dl-card__main" onClick={openOffline} aria-label={canPlay ? `${extra.downloadPlay} ${task.title}` : undefined}>
      <span className="dl-card__poster">
        <MediaImage src={task.poster} fallback={<span className="dl-card__poster-fallback"><Icon name="film" size="sm" /></span>} />
        {canPlay && <span className="dl-card__play" aria-hidden="true"><Icon name="play" size="sm" /></span>}
      </span>
      <span className="dl-card__info">
        <span className="dl-card__title">{task.title || extra.downloadUnknownTitle}</span>
        <span className="dl-card__sub">{meta}</span>
        <span className="dl-card__progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span className="dl-card__progress-fill" style={{ width: `${pct}%` }} /></span>
        <span className="dl-card__status">
          <span className="dl-card__state">{statusText(task)}</span>
          <span className="dl-card__size">{task.status === 'completed' ? sizeText : `${fmt(extra.downloadPercent, { percent: pct })} · ${sizeText}`}</span>
        </span>
      </span>
    </button>
    <div className="dl-card__actions">
      {(task.status === 'downloading' || task.status === 'queued') && <button type="button" className="btn btn--sm" disabled={busy} onClick={() => onAction(task, 'pause')}><Icon name="pause" size="sm" />{extra.downloadPause}</button>}
      {task.status === 'paused' && <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => onAction(task, 'resume')}><Icon name="play" size="sm" />{extra.downloadResume}</button>}
      {task.status === 'failed' && <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => onAction(task, 'retry')}><Icon name="refresh" size="sm" />{extra.downloadRetry}</button>}
      {canPlay && <button type="button" className="btn btn--primary btn--sm" onClick={openOffline}><Icon name="play" size="sm" />{extra.downloadPlay}</button>}
      <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => onAction(task, 'delete')}><Icon name="trash" size="sm" />{extra.downloadDelete}</button>
    </div>
  </li>
}

/** 离线播放页：读取已完成任务，通过本地代理地址（/__panda/offline/...）播放 HLS 或 mp4。 */
export function OfflinePlayerPage({ id }: { id: string }) {
  const api = window.panda?.downloads
  const [task, setTask] = useState<DownloadTask>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>()
  const [mediaError, setMediaError] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  useBackHandler(true, () => back('/downloads'))

  useEffect(() => {
    let cancelled = false
    if (!api) { setLoading(false); return }
    void api.list().then(list => {
      if (cancelled) return
      setTask(list.find(entry => entry.id === id))
      setLoading(false)
    }, err => {
      if (cancelled) return
      setLoadError(err)
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [api, id])

  const playUrl = task?.status === 'completed' ? task.playUrl : undefined
  const isHls = Boolean(playUrl && /\.m3u8(\?|#|$)/i.test(playUrl))
  useEffect(() => {
    const video = videoRef.current
    if (!video || !playUrl) return
    let instance: Hls | undefined
    let disposed = false
    setMediaError(false)
    if (!isHls || video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = playUrl
      return () => { video.removeAttribute('src'); video.load() }
    }
    void import('hls.js').then(({ default: HlsClass }) => {
      if (disposed) return
      if (!HlsClass.isSupported()) { setMediaError(true); return }
      instance = new HlsClass({ enableWorker: true })
      instance.on(HlsClass.Events.ERROR, (_event, data) => { if (data.fatal) setMediaError(true) })
      instance.loadSource(playUrl)
      instance.attachMedia(video)
    }).catch(() => { if (!disposed) setMediaError(true) })
    return () => {
      disposed = true
      instance?.destroy()
      video.removeAttribute('src')
      video.load()
    }
  }, [playUrl, isHls])

  const title = task ? (task.title || extra.downloadUnknownTitle) : extra.downloadOfflineTitle
  const subtitle = task ? [fmt(extra.downloadEpisode, { n: task.episode }), task.episodeTitle, task.quality, extra.downloadOfflineSource].filter(Boolean).join(' · ') : ''
  return <main className="page offline-page">
    <header className="userscript-head offline-head">
      <button type="button" className="userscript-back" aria-label={extra.downloadOfflineBack} onClick={() => back('/downloads')}><Icon name="chevron-left" /></button>
      <div className="userscript-head__text">
        <h1 className="userscript-title">{title}</h1>
        <p className="userscript-sub">{subtitle || ' '}</p>
      </div>
    </header>
    <div className="offline-body">
      {loading ? <div className="userscript-state"><Spinner /></div>
        : loadError ? <div className="userscript-state"><p>{errorText(loadError)}</p><button type="button" className="btn" onClick={() => back('/downloads')}>{extra.downloadOfflineBack}</button></div>
          : !task ? <EmptyState icon="download" text={extra.downloadOfflineNotFound}><button type="button" className="btn" onClick={() => back('/downloads')}>{extra.downloadOfflineBack}</button></EmptyState>
            : !playUrl ? <EmptyState icon="download" text={extra.downloadOfflineMissing}><button type="button" className="btn" onClick={() => back('/downloads')}>{extra.downloadOfflineBack}</button></EmptyState>
              : <>
                <div className="offline-player">
                  <video ref={videoRef} className="offline-player__video" controls playsInline preload="metadata" poster={task.poster ?? undefined}
                    onError={() => { if (videoRef.current?.error) setMediaError(true) }} />
                  {mediaError && <div className="offline-player__error" role="alert"><Icon name="alert" /><span>{extra.downloadPlayFailed}</span></div>}
                </div>
                <section className="offline-meta">
                  <span className="offline-meta__badge"><Icon name="download" size="sm" />{extra.downloadOfflineSource}</span>
                  <h2 className="offline-meta__title">{task.title}{task.episodeTitle ? ` · ${task.episodeTitle}` : ''}</h2>
                  <p className="offline-meta__sub">{subtitle}</p>
                  <div className="offline-meta__actions">
                    <button type="button" className="btn btn--sm" onClick={() => back('/downloads')}>{extra.downloadsTitle}</button>
                  </div>
                </section>
              </>}
    </div>
  </main>
}