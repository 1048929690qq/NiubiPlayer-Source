import { useEffect, useMemo, useState } from 'react'
import type { UserscriptSnapshot } from '../shared/api'
import { fmt, t } from '../contract/copy'
import { extra } from '../copy.extra'
import { dataAttr, Icon, Spinner } from './components'
import { back, go, useBackHandler } from './router'
import { errorText, useConfirm, useNotify, useRemote } from './state'

export type VideoSite = { id: string; name: string; url: string; badge: string; color: string }

/** Mobile-first entry pages for the platforms handled by the built-in userscript. */
export const VIDEO_SITES: readonly VideoSite[] = [
  { id: 'iqiyi', name: '爱奇艺', url: 'https://m.iqiyi.com/', badge: '爱', color: '#22C55E' },
  { id: 'tencent', name: '腾讯视频', url: 'https://m.v.qq.com/', badge: '腾', color: '#2F9BFF' },
  { id: 'youku', name: '优酷', url: 'https://m.youku.com/', badge: '优', color: '#FF6A3D' },
  { id: 'mgtv', name: '芒果TV', url: 'https://m.mgtv.com/', badge: '芒', color: '#FB923C' },
  { id: 'bilibili', name: '哔哩哔哩', url: 'https://m.bilibili.com/', badge: 'B', color: '#FB7299' },
  { id: 'sohu', name: '搜狐视频', url: 'https://tv.sohu.com/', badge: '搜', color: '#EF4444' },
  { id: 'pptv', name: 'PPTV', url: 'https://m.pptv.com/', badge: 'P', color: '#EAB308' },
  { id: 'letv', name: '乐视视频', url: 'https://www.le.com/', badge: '乐', color: '#14B8A6' },
  { id: 'acfun', name: 'AcFun', url: 'https://www.acfun.cn/', badge: 'A', color: '#F43F5E' },
  { id: '1905', name: '1905电影网', url: 'https://www.1905.com/', badge: '1905', color: '#6366F1' },
]

export function scriptMeta(text: string): { name?: string; version?: string } {
  const head = text.slice(0, 1600)
  const pick = (key: string) => new RegExp(`^\\s*//\\s*@${key}\\s+(.+?)\\s*$`, 'm').exec(head)?.[1]
  return { name: pick('name'), version: pick('version') }
}

export function VideoSitesSettings() {
  const notify = useNotify()
  const open = async (site: VideoSite) => {
    const api = window.panda?.sites
    if (!api) { notify(extra.siteOpenFailed); return }
    try { await api.open(site.url, site.name) } catch { notify(extra.siteOpenFailed) }
  }
  return <section className="setgroup site-group">
    <h2 className="setgroup__label"><Icon name="tv" size="sm" />{extra.videoSites}</h2>
    <p className="site-group__hint">{extra.videoSitesHint}</p>
    <div className="site-grid">
      {VIDEO_SITES.map(site => <button key={site.id} type="button" className="site-tile" aria-label={site.name} onClick={() => void open(site)}>
        <span className="site-tile__badge" data-wide={dataAttr(site.badge.length > 1)} style={{ background: site.color }}>{site.badge}</span>
        <span className="site-tile__name">{site.name}</span>
      </button>)}
    </div>
  </section>
}

export function UserscriptSettings() {
  const notify = useNotify()
  const api = window.panda?.sites
  const remote = useRemote(() => api ? api.userscript() : Promise.resolve<UserscriptSnapshot>({ text: '', custom: false, enabled: true }), [])
  const [snapshot, setSnapshot] = useState<UserscriptSnapshot>()
  useEffect(() => { if (remote.data) setSnapshot(remote.data) }, [remote.data])
  const current = snapshot ?? remote.data
  const meta = useMemo(() => scriptMeta(current?.text ?? ''), [current?.text])
  const toggle = async (enabled: boolean) => {
    if (!api || !current) return
    setSnapshot({ ...current, enabled })
    try { setSnapshot(await api.setUserscriptEnabled(enabled)) }
    catch { setSnapshot(current); notify(extra.userscriptToggleFailed) }
  }
  const scriptSub = [
    meta.version ? fmt(extra.userscriptVersion, { v: meta.version }) : '',
    current?.custom ? extra.userscriptModified : extra.userscriptBuiltin,
    current?.enabled === false ? extra.userscriptDisabledHint : '',
  ].filter(Boolean).join(' · ')
  return <section className="setgroup script-group">
    <h2 className="setgroup__label"><Icon name="globe" size="sm" />{extra.userscript}</h2>
    <div className="setrow">
      <span className="setrow__label"><span className="setrow__icon"><Icon name="globe" size="sm" /></span>{extra.userscriptAutoRun}</span>
      <button type="button" role="switch" className="switch" aria-label={extra.userscriptAutoRun} aria-checked={Boolean(current?.enabled)}
        data-checked={dataAttr(current?.enabled)} disabled={!current} onClick={() => void toggle(!current?.enabled)}><span className="switch__thumb" /></button>
    </div>
    <div className="setrow setrow--script">
      <div className="setrow__info">
        <span className="setrow__label"><span className="setrow__icon"><Icon name="link" size="sm" /></span>{meta.name ?? (current?.custom ? extra.userscriptCustom : extra.userscriptBuiltin)}</span>
        <span className="setrow__hint">{scriptSub}</span>
      </div>
      <div className="setrow__side">
        <button type="button" className="btn btn--sm" disabled={!api} onClick={() => go('/userscript')}>{extra.userscriptEdit}</button>
      </div>
    </div>
  </section>
}

export function UserscriptPage() {
  const notify = useNotify()
  const confirm = useConfirm()
  const api = window.panda?.sites
  const remote = useRemote(() => api ? api.userscript() : Promise.reject(new Error('unavailable')), [])
  const [text, setText] = useState<string>()
  const [base, setBase] = useState<UserscriptSnapshot>()
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)
  useEffect(() => {
    if (remote.data) { setBase(remote.data); setText(remote.data.text) }
  }, [remote.data])
  const dirty = Boolean(base && text !== undefined && text !== base.text)
  const meta = useMemo(() => scriptMeta(text ?? ''), [text])
  const leave = async () => {
    if (dirty && !await confirm({ title: extra.userscriptUnsavedTitle, confirm: extra.userscriptUnsavedConfirm, danger: true })) return
    back('/settings')
  }
  useBackHandler(dirty, () => { void leave() })
  const save = async () => {
    if (!api || text === undefined) return
    if (!text.trim()) { notify(extra.userscriptEmpty); return }
    setSaving(true)
    try {
      const next = await api.saveUserscript(text.replace(/\r\n/g, '\n'))
      setBase(next)
      setText(next.text)
      notify(extra.userscriptSaved)
    } catch { notify(extra.userscriptSaveFailed) }
    finally { setSaving(false) }
  }
  const reset = async () => {
    if (!api) return
    if (!await confirm({ title: extra.userscriptResetConfirm, confirm: extra.userscriptReset, danger: true })) return
    setResetting(true)
    try {
      const next = await api.resetUserscript()
      setBase(next)
      setText(next.text)
      notify(extra.userscriptResetDone)
    } catch { notify(extra.userscriptResetFailed) }
    finally { setResetting(false) }
  }
  return <main className="page userscript-page">
    <header className="userscript-head">
      <button type="button" className="userscript-back" aria-label={extra.userscriptBack} onClick={() => void leave()}><Icon name="chevron-left" /></button>
      <div className="userscript-head__text">
        <h1 className="userscript-title">{extra.userscriptTitle}</h1>
        <p className="userscript-sub">
          {meta.name ?? (base?.custom ? extra.userscriptCustom : extra.userscriptBuiltin)}
          {base?.custom ? ` · ${extra.userscriptModified}` : (meta.name && meta.version ? ` · ${fmt(extra.userscriptVersion, { v: meta.version })}` : '')}
        </p>
      </div>
      <button type="button" className="btn btn--sm userscript-save" disabled={!dirty || saving || resetting} onClick={() => void save()}>{extra.userscriptSave}</button>
    </header>
    <div className="userscript-editor">
      {!text && remote.loading ? <div className="userscript-state"><Spinner /></div>
        : !text && remote.error ? <div className="userscript-state"><p>{errorText(remote.error)}</p><button type="button" className="btn" onClick={remote.reload}>{t.action.retry}</button></div>
          : <textarea className="userscript-textarea" spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off" aria-label={extra.userscriptTitle}
            value={text ?? ''} onChange={event => setText(event.target.value)} />}
    </div>
    <footer className="userscript-foot">
      <p className="userscript-hint">{extra.userscriptHint}</p>
      <div className="userscript-actions">
        <button type="button" className="btn btn--sm" disabled={!base?.custom || saving || resetting} onClick={() => void reset()}>{extra.userscriptReset}</button>
        <span className="userscript-status">{dirty ? extra.userscriptModified : ''}</span>
      </div>
    </footer>
  </main>
}