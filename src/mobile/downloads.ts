import type { DownloadAction, DownloadInput, DownloadTask, DownloadsApi } from '../shared/api'
import { getNativeConfigSync } from './native-bridge'

async function readError(res: Response): Promise<Error> {
  let message = ''
  try {
    const body = (await res.json()) as { error?: string }
    message = typeof body.error === 'string' ? body.error : ''
  } catch {
    /* Non-JSON error body. */
  }
  return new Error(message || `请求失败 (${res.status})`)
}

/** Android-only bridge to the native download manager (LocalProxyServer /__panda/downloads/*). */
export function createDownloadsApi(): DownloadsApi {
  return {
    async list(): Promise<DownloadTask[]> {
      const cfg = getNativeConfigSync()
      const res = await fetch(`${cfg.origin}/__panda/downloads`, {
        headers: { 'X-Panda-Token': cfg.token },
        cache: 'no-store',
      })
      if (!res.ok) throw await readError(res)
      const data = (await res.json()) as { tasks?: DownloadTask[] }
      return Array.isArray(data.tasks) ? data.tasks : []
    },
    async add(input: DownloadInput): Promise<{ existed: boolean; task: DownloadTask }> {
      const cfg = getNativeConfigSync()
      const res = await fetch(`${cfg.origin}/__panda/downloads/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Panda-Token': cfg.token },
        body: JSON.stringify(input),
      })
      if (!res.ok) throw await readError(res)
      return (await res.json()) as { existed: boolean; task: DownloadTask }
    },
    async action(id: string, action: DownloadAction): Promise<DownloadTask[]> {
      const cfg = getNativeConfigSync()
      const res = await fetch(`${cfg.origin}/__panda/downloads/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Panda-Token': cfg.token },
        body: JSON.stringify({ id, action }),
      })
      if (!res.ok) throw await readError(res)
      const data = (await res.json()) as { tasks?: DownloadTask[] }
      return Array.isArray(data.tasks) ? data.tasks : []
    },
  }
}