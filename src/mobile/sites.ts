import type { UserscriptSnapshot } from '../shared/api'
import { getNativeConfigSync, nativeAction } from './native-bridge'

async function userscriptRequest(method: 'GET' | 'PUT' | 'DELETE', body?: unknown): Promise<UserscriptSnapshot> {
  const cfg = getNativeConfigSync()
  if (!cfg.token) throw new Error('Native host unavailable')
  const res = await fetch(`${cfg.origin}/__panda/userscript`, {
    method,
    headers: {
      'X-Panda-Token': cfg.token,
      ...(body !== undefined ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  })
  if (!res.ok) {
    let message = ''
    try {
      message = ((await res.json()) as { error?: string }).error ?? ''
    } catch {
      /* Ignore non-JSON error payloads. */
    }
    throw new Error(message || `HTTP ${res.status}`)
  }
  return (await res.json()) as UserscriptSnapshot
}

/** Android native site browser + built-in userscript editor bridge. */
export function createSitesApi() {
  return {
    open: (url: string, title: string) => nativeAction('open-site', { url, title }),
    userscript: () => userscriptRequest('GET'),
    saveUserscript: (text: string) => userscriptRequest('PUT', { text }),
    setUserscriptEnabled: (enabled: boolean) => userscriptRequest('PUT', { enabled }),
    resetUserscript: () => userscriptRequest('DELETE'),
  }
}