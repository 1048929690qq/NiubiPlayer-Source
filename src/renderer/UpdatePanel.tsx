import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { fmt, t } from '../contract/copy'
import type { UpdateResult } from '../shared/api'
import { extra } from '../copy.extra'
import { checkForUpdatesNow, clearUpdateResult, getUpdateCenter, setUpdatePrefs, subscribeUpdateCenter } from '../mobile/update-center'
import { normalizeUpdateSource, updateSourceLabel } from '../mobile/updates'
import { dataAttr, Icon } from './components'
import { useBackHandler } from './router'
import { useConfirm, useNotify } from './state'
import { formatBytes } from './DownloadsPage'

type AvailableUpdate = Extract<UpdateResult, { status: 'available' }>

function formatPublished(value?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 安卓端「软件更新」设置：检查更新、进度/取消、安装、自动检查开关、自定义更新源。 */
export function AndroidUpdateSettings() {
  const notify = useNotify()
  const confirm = useConfirm()
  const center = useSyncExternalStore(subscribeUpdateCenter, getUpdateCenter, getUpdateCenter)
  const [downloading, setDownloading] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [percent, setPercent] = useState<number>()
  const [downloaded, setDownloaded] = useState(false)
  const [sourceOpen, setSourceOpen] = useState(false)
  const [sourceText, setSourceText] = useState(center.prefs.source)
  const [sourceError, setSourceError] = useState<string>()
  const [fresh, setFresh] = useState(false)
  const cardRef = useRef<HTMLDivElement>(null)

  // 找到最新版后把更新卡片滚动到视野中间（打开设置时已有待更新版本、或手动检查发现新版本）。
  const revealLatest = () => {
    requestAnimationFrame(() => {
      const el = cardRef.current
      if (!el) return
      const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' })
    })
  }

  useEffect(() => {
    if (center.result?.status === 'available') {
      const timer = window.setTimeout(revealLatest, 120)
      return () => window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => window.panda.app.onUpdateProgress(({ transferred, total }) => {
    setPercent(total > 0 ? Math.min(100, Math.floor((transferred / total) * 100)) : undefined)
  }), [])

  useBackHandler(sourceOpen, () => { setSourceOpen(false) })

  const closeSource = () => { setSourceOpen(false); setSourceError(undefined) }

  const openSource = () => {
    setSourceText(center.prefs.source)
    setSourceError(undefined)
    setSourceOpen(true)
  }

  const saveSource = () => {
    let normalized: string
    try {
      normalized = normalizeUpdateSource(sourceText)
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      setSourceError(message && message !== 'Invalid URL' ? message : extra.updateSourceInvalid)
      return
    }
    const hadSource = Boolean(center.prefs.source)
    setUpdatePrefs({ source: normalized })
    setSourceOpen(false)
    setSourceError(undefined)
    setDownloaded(false)
    setPercent(undefined)
    clearUpdateResult()
    notify(normalized || !hadSource ? extra.updateSourceSaved : extra.updateSourceReset)
  }

  const check = async () => {
    setDownloaded(false)
    setPercent(undefined)
    setFresh(false)
    try {
      const result = await checkForUpdatesNow()
      if (result.status === 'current') notify(t.settings.upToDate)
      else if (result.status === 'unpublished') notify(extra.updateUnpublished)
      else if (result.status === 'available') {
        // 发现新版本后直接把最新版卡片定位到屏幕中间，不需要手动往下翻。
        revealLatest()
        setFresh(true)
        window.setTimeout(() => setFresh(false), 1800)
      }
    } catch (error) {
      notify(error instanceof Error && error.message ? error.message : extra.updateFailed)
    }
  }

  const install = async () => {
    setInstalling(true)
    try {
      await window.panda.app.installUpdate()
    } catch (error) {
      notify(error instanceof Error && error.message ? error.message : extra.updateInstallFailed)
    } finally {
      setInstalling(false)
    }
  }

  const download = async (available: AvailableUpdate) => {
    if (downloaded) { await install(); return }
    try {
      setDownloading(true)
      setPercent(0)
      const ready = await window.panda.app.downloadUpdate()
      if (!ready) return
      setDownloaded(true)
      setDownloading(false)
      setPercent(undefined)
      const confirmed = await confirm({ title: fmt(extra.updateReadyOpenConfirm, { v: available.version }), confirm: extra.updateInstallNow })
      if (confirmed) await install()
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : extra.updateDownloadFailed
      if (message === extra.updateDownloadCancelled) {
        setDownloaded(false)
        notify(extra.updateCancelled)
      } else {
        notify(message)
      }
    } finally {
      setDownloading(false)
      setPercent(undefined)
    }
  }

  const cancel = () => { void window.panda.app.cancelUpdate?.().catch(() => {}) }

  const result = center.result
  const available = result?.status === 'available' ? result : undefined
  const busy = center.checking || downloading || installing
  const downloadLabel = downloading
    ? (percent !== undefined && percent > 0 ? fmt(extra.updateDownloadingProgress, { percent }) : extra.updateDownloading)
    : downloaded ? extra.updateInstallApk : extra.updateDownload
  const metaParts = available ? [
    available.size ? `${extra.updateSizeLabel} ${formatBytes(available.size)}` : '',
    available.publishedAt ? `${extra.updatePublishedAt} ${formatPublished(available.publishedAt)}` : '',
  ].filter(Boolean) : []
  const title = center.checking ? extra.updateChecking
    : available ? fmt(extra.updateAvailable, { v: available.version })
      : result?.status === 'current' ? t.settings.upToDate
        : result?.status === 'unpublished' ? extra.updateUnpublished
          : center.error ? extra.updateFailed
            : extra.updateIdle

  return <section className="setgroup update-group">
    <h2 className="setgroup__label"><Icon name="refresh" size="sm" />{extra.updateGroupTitle}</h2>
    <div className="update-card" ref={cardRef} data-fresh={dataAttr(fresh)} data-status={available ? 'available' : result?.status ?? 'idle'} data-checking={dataAttr(center.checking)}>
      <div className="update-card__head">
        <span className="update-card__icon" aria-hidden="true"><Icon name={available ? 'download' : 'refresh'} size="sm" /></span>
        <div className="update-card__text">
          <span className="update-card__title" role="status">{title}</span>
          {metaParts.length > 0 && <span className="update-card__meta">{metaParts.join(' · ')}</span>}
        </div>
        <button type="button" className="btn btn--sm update-card__check" disabled={busy} onClick={() => void check()}>{center.checking ? extra.updateChecking : extra.updateCheckNow}</button>
      </div>
      {center.error && !center.checking && <p className="update-card__error" role="alert">{center.error}</p>}
      {available && <>
        <div className="update-notes">
          <p className="update-notes__title">{extra.updateNotes}</p>
          <p className="update-notes__body">{available.notes || extra.updateNotesEmpty}</p>
        </div>
        {downloading && <div className="update-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? 0}><span className="update-progress__fill" style={{ width: `${percent ?? 0}%` }} /></div>}
        {!available.canDownload && <p className="update-card__hint">{extra.updateNoDigest}</p>}
        <div className="update-card__actions">
          {available.canDownload && <button type="button" className="btn btn--primary btn--sm" disabled={installing || (downloading && percent === undefined)} onClick={() => void download(available)}>{installing ? extra.updateInstaller : downloadLabel}</button>}
          {downloading && <button type="button" className="btn btn--ghost btn--sm" onClick={cancel}>{extra.updateCancel}</button>}
          {available.canOpenReleases && <button type="button" className="btn btn--sm" disabled={downloading || installing} onClick={() => void window.panda.app.openReleases().catch(() => notify(extra.updateFailed))}>{extra.openReleases}</button>}
        </div>
      </>}
    </div>
    <div className="setrow">
      <div className="setrow__info">
        <span className="setrow__label">{extra.updateAutoCheck}</span>
        <span className="setrow__hint">{extra.updateAutoCheckHint}</span>
      </div>
      <button type="button" role="switch" className="switch" aria-label={extra.updateAutoCheck} aria-checked={center.prefs.autoCheck} data-checked={dataAttr(center.prefs.autoCheck)} onClick={() => setUpdatePrefs({ autoCheck: !center.prefs.autoCheck })}><span className="switch__thumb" /></button>
    </div>
    <div className="setrow">
      <div className="setrow__info">
        <span className="setrow__label">{extra.updateSource}</span>
        <span className="setrow__hint">{fmt(extra.updateSourceCurrent, { source: updateSourceLabel(center.prefs.source) })}</span>
      </div>
      <div className="setrow__side"><button type="button" className="btn btn--sm" onClick={openSource}>{extra.updateSourceEdit}</button></div>
    </div>
    {sourceOpen && createPortal(<div className="update-source-layer" role="presentation" onClick={event => { if (event.target === event.currentTarget) closeSource() }}>
      <div className="update-source-sheet" role="dialog" aria-modal="true" aria-label={extra.updateSourceDialogTitle}>
        <header className="update-source-sheet__head">
          <h3 className="update-source-sheet__title">{extra.updateSourceDialogTitle}</h3>
          <button type="button" className="icon-btn" aria-label={t.action.close} onClick={closeSource}><Icon name="close" size="sm" /></button>
        </header>
        <p className="update-source-sheet__desc">{extra.updateSourceDialogDesc}</p>
        <input className="update-source-sheet__input" type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
          value={sourceText} placeholder={extra.updateSourcePlaceholder} aria-label={extra.updateSource}
          onChange={event => { setSourceText(event.target.value); setSourceError(undefined) }}
          onKeyDown={event => { if (event.key === 'Enter') saveSource() }} />
        {sourceError && <p className="update-source-sheet__error" role="alert">{sourceError}</p>}
        <div className="update-source-sheet__actions">
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setSourceText(''); setSourceError(undefined) }}>{extra.updateSourceDefault}</button>
          <button type="button" className="btn btn--primary btn--sm" onClick={saveSource}>{extra.updateSourceSave}</button>
        </div>
      </div>
    </div>, document.querySelector('.app') ?? document.body)}
  </section>
}