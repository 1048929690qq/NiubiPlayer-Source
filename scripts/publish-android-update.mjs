#!/usr/bin/env node
/**
 * 把安卓安装包发布到 GitHub 更新库（默认 1048929690qq/NiubiPlayer，显示名“牛逼播放器”）。
 *
 * 发布内容：
 *   1. GitHub Release（tag 形如 v1.2.22），附带资产 NiubiPlayer-Android-1.2.22.apk（GitHub 资产名不支持中文，用 NiubiPlayer 即“牛逼播放器”）
 *   2. 仓库根目录 update.json（版本清单，供“自定义更新源”或镜像使用）
 *
 * 用法（在项目根目录）：
 *   npm run release:android                      # 用已构建好的 app-release.apk 发布
 *   npm run release:android -- --build           # 先构建（bundle + Release APK）再发布
 *   npm run release:android -- --notes "修复了 xxx"
 *   npm run release:android -- --notes-file notes.md
 *   npm run release:android -- --force           # 覆盖同版本已发布的安装包（不推荐）
 *
 * 发布前先在 versions.json 把 android.version 和 android.versionCode 调大，
 * 这样已安装旧版的用户打开 App → 设置 → 软件更新，就会看到新版本并下载安装。
 *
 * 鉴权：优先读环境变量 GH_TOKEN / GITHUB_TOKEN；否则调用本机 git 凭据
 * （Git Credential Manager 登录过的 GitHub 账号）。
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { request } from 'node:https'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const APK_PATH = join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
const VERSIONS_PATH = join(ROOT, 'versions.json')
const UPDATES_SRC = join(ROOT, 'src', 'mobile', 'updates.ts')
const USER_AGENT = 'niubi-android-release'

function parseArgs(argv) {
  const args = { build: false, notes: undefined, notesFile: undefined, apk: undefined, force: false, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    if (key === '--build') args.build = true
    else if (key === '--force') args.force = true
    else if (key === '--help' || key === '-h') args.help = true
    else if (key === '--notes') args.notes = argv[++i] ?? ''
    else if (key === '--notes-file') args.notesFile = argv[++i]
    else if (key === '--apk') args.apk = argv[++i]
    else throw new Error(`未知参数：${key}`)
  }
  return args
}

function readRepoSlug() {
  const match = /const UPDATE_REPO_SLUG = '([^']+)'/.exec(readFileSync(UPDATES_SRC, 'utf8'))
  if (!match) throw new Error('src/mobile/updates.ts 中未找到 UPDATE_REPO_SLUG')
  const [owner, repo] = match[1].split('/')
  if (!owner || !repo) throw new Error(`UPDATE_REPO_SLUG 格式不正确：${match[1]}`)
  return { owner, repo }
}

function readVersion() {
  const versions = JSON.parse(readFileSync(VERSIONS_PATH, 'utf8'))
  const android = versions.android ?? {}
  if (typeof android.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(android.version)) {
    throw new Error('versions.json 中缺少合法的 android.version（如 1.2.21）')
  }
  const versionCode = Number(android.versionCode)
  if (!Number.isSafeInteger(versionCode) || versionCode <= 0) {
    throw new Error('versions.json 中缺少合法的 android.versionCode')
  }
  return { version: android.version, versionCode }
}

function run(command, args, extraEnv = {}, cwd = ROOT) {
  console.log(`\n$ ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...extraEnv },
  })
  if (result.status !== 0) throw new Error(`命令失败（${result.status}）：${command} ${args.join(' ')}`)
}

function buildAndroid() {
  const env = {}
  if (!process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT) {
    const sdk = join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk')
    if (existsSync(sdk)) env.ANDROID_HOME = sdk
  }
  run('npm', ['run', 'build:mobile'])
  const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew'
  run(gradlew, [':app:assembleRelease', '--console=plain'], env, join(ROOT, 'android'))
}

function resolveToken() {
  const fromEnv = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (fromEnv) return fromEnv.trim()
  try {
    const result = spawnSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n',
      encoding: 'utf8',
      cwd: ROOT,
    })
    const line = (result.stdout ?? '').split(/\r?\n/).find(item => item.startsWith('password='))
    if (result.status === 200 || (line && line.length > 'password='.length)) {
      return line.slice('password='.length).trim()
    }
  } catch {
    /* fall through */
  }
  throw new Error('未找到 GitHub 凭据：请设置 GH_TOKEN / GITHUB_TOKEN 环境变量，或先用 git 登录过 GitHub')
}

const agents = new Map()

function requestRaw(method, url, { headers = {}, body, timeoutMs = 60_000 } = {}) {
  return new Promise((resolveRequest, rejectRequest) => {
    const urlObj = new URL(url)
    const req = request({
      method,
      hostname: urlObj.hostname,
      path: `${urlObj.pathname}${urlObj.search}`,
      headers: { ...headers, 'Content-Length': body ? Buffer.byteLength(body) : 0 },
      timeout: timeoutMs,
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolveRequest({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('timeout', () => req.destroy(new Error('请求超时')))
    req.on('error', rejectRequest)
    if (body) req.write(body)
    req.end()
  })
}

function createApi(token) {
  const baseHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': USER_AGENT,
  }
  async function api(method, path, payload, { allow404 = false } = {}) {
    const body = payload === undefined ? undefined : JSON.stringify(payload)
    const res = await requestRaw(method, `https://api.github.com${path}`, {
      headers: body ? { ...baseHeaders, 'Content-Type': 'application/json' } : baseHeaders,
      body,
    })
    if (allow404 && res.status === 404) return undefined
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`GitHub API ${method} ${path} 失败（HTTP ${res.status}）：${res.text.slice(0, 400)}`)
    }
    return res.text ? JSON.parse(res.text) : undefined
  }
  function uploadAsset(uploadUrl, buffer) {
    return new Promise((resolveUpload, rejectUpload) => {
      const urlObj = new URL(uploadUrl)
      const req = request({
        method: 'POST',
        hostname: urlObj.hostname,
        path: `${urlObj.pathname}${urlObj.search}`,
        headers: {
          ...baseHeaders,
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Length': buffer.length,
        },
        timeout: 10 * 60_000,
      }, res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
            rejectUpload(new Error(`上传安装包失败（HTTP ${res.statusCode}）：${text.slice(0, 400)}`))
            return
          }
          resolveUpload(JSON.parse(text))
        })
      })
      req.on('timeout', () => req.destroy(new Error('上传超时')))
      req.on('error', rejectUpload)
      req.end(buffer)
    })
  }
  return { api, uploadAsset, agents }
}

async function putFile(api, owner, repo, path, content, message) {
  const existing = await api('GET', `/repos/${owner}/${repo}/contents/${path}`, undefined, { allow404: true })
  const payload = {
    message,
    content: Buffer.from(content, 'utf8').toString('base64'),
    ...(existing?.sha ? { sha: existing.sha } : {}),
  }
  return api('PUT', `/repos/${owner}/${repo}/contents/${path}`, payload)
}

function readmeText(slug) {
  return `# 牛逼播放器 · 安卓更新库

这个仓库只做一件事：存放 **牛逼播放器安卓端安装包与版本信息**。不包含 App 源码。
安装过 App 的用户不需要重新下载安装包：打开 App →「设置」→「软件更新」→「检查更新」，即可下载并安装最新版（启动时也会静默自动检查，每 12 小时最多一次）。

## 目录说明

- **Releases**：每个版本一个 Release（标签形如 \`v1.2.22\`），资产文件固定命名为 \`NiubiPlayer-Android-<版本号>.apk\`（GitHub 资产名不支持中文，NiubiPlayer 即“牛逼播放器”）。
- **update.json**：最新版本的清单文件（版本号、下载地址、大小、SHA-256、更新说明），可用于「自定义更新源」或镜像加速。

## 发布新版本（维护者）

在源码项目中：

1. 修改 \`versions.json\`，把 \`android.version\` 和 \`android.versionCode\` 调大（例如 1.2.22 / 22）。
2. 运行 \`npm run release:android -- --build --notes-file release-notes/android-<版本号>.md\`，脚本会自动构建并上传到本仓库的 Releases，同时刷新 \`update.json\`。

完成后再打开 App 检查更新，就能收到新版本。

仓库地址：https://github.com/${slug}
`
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log('用法：npm run release:android -- [--build] [--notes "更新说明"] [--notes-file 文件] [--apk 路径] [--force]')
    return
  }
  const { owner, repo } = readRepoSlug()
  const { version, versionCode } = readVersion()
  const apkPath = args.apk ? resolve(process.cwd(), args.apk) : APK_PATH
  console.log(`更新库：${owner}/${repo}`)
  console.log(`版本：v${version}（versionCode ${versionCode}）`)

  if (args.build) buildAndroid()
  if (!existsSync(apkPath)) throw new Error(`找不到安装包：${apkPath}（可加 --build 先构建）`)

  const buffer = readFileSync(apkPath)
  const size = buffer.length
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const assetName = `NiubiPlayer-Android-${version}.apk`
  const tag = `v${version}`
  const downloadUrl = `https://github.com/${owner}/${repo}/releases/download/${tag}/${assetName}`
  const releaseUrl = `https://github.com/${owner}/${repo}/releases/tag/${tag}`
  console.log(`安装包：${apkPath}`)
  console.log(`大小：${size} 字节  SHA-256：${sha256}`)

  const token = resolveToken()
  const { api, uploadAsset } = createApi(token)

  // 0. 空仓库需要先有提交（README）才能创建 Release / tag
  let repoInfo = await api('GET', `/repos/${owner}/${repo}`)
  const defaultBranch = repoInfo.default_branch || 'main'
  const readme = await api('GET', `/repos/${owner}/${repo}/contents/README.md`, undefined, { allow404: true })
  if (!readme) {
    await putFile(api, owner, repo, 'README.md', readmeText(`${owner}/${repo}`), 'docs: 更新库说明')
    console.log('已创建 README.md，初始化默认分支')
    repoInfo = await api('GET', `/repos/${owner}/${repo}`)
  }

  let notes = args.notes
  if (!notes && args.notesFile) notes = readFileSync(resolve(process.cwd(), args.notesFile), 'utf8').trim()
  if (!notes) {
    const autoNotes = join(ROOT, 'release-notes', `android-${version}.md`)
    if (existsSync(autoNotes)) notes = readFileSync(autoNotes, 'utf8').trim()
  }
  if (!notes) notes = `牛逼播放器 v${version} 安卓版更新（versionCode ${versionCode}）。`

  // 1. Release
  let release = await api('GET', `/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`, undefined, { allow404: true })
  if (release) {
    release = await api('PATCH', `/repos/${owner}/${repo}/releases/${release.id}`, { name: `牛逼播放器 v${version}`, body: notes, draft: false, prerelease: false })
    console.log(`已存在 Release ${tag}，已更新说明`)
  } else {
    release = await api('POST', `/repos/${owner}/${repo}/releases`, {
      tag_name: tag,
      target_commitish: repoInfo.default_branch || defaultBranch,
      name: `牛逼播放器 v${version}`,
      body: notes,
      draft: false,
      prerelease: false,
    })
    console.log(`已创建 Release ${tag}`)
  }

  // 2. 资产（同名同哈希则跳过，不同则替换）
  const existingAsset = (release.assets ?? []).find(item => item.name === assetName)
  if (existingAsset) {
    const sameDigest = existingAsset.digest === `sha256:${sha256}` && existingAsset.size === size
    if (sameDigest) {
      console.log(`资产 ${assetName} 已存在且内容一致，跳过上传`)
    } else {
      // 同一版本号替换安装包会让已经拿到旧清单（旧 sha256）的用户校验失败，
      // 正常发版请把 versions.json 的版本号调大；确需覆盖时加 --force。
      if (!args.force) {
        throw new Error(`v${version} 的安装包已发布且内容不同。请先把 versions.json 的 android.version/versionCode 调大后重新发布；确需覆盖同版本请加 --force`)
      }
      console.log(`资产 ${assetName} 已存在但内容不同，替换为新包（--force）`)
      await api('DELETE', `/repos/${owner}/${repo}/releases/assets/${existingAsset.id}`)
      release.assets = release.assets.filter(item => item.id !== existingAsset.id)
    }
  }
  if (!(release.assets ?? []).some(item => item.name === assetName)) {
    const uploaded = await uploadAsset(`https://uploads.github.com/repos/${owner}/${repo}/releases/${release.id}/assets?name=${encodeURIComponent(assetName)}`, buffer)
    if (uploaded.state !== 'uploaded') throw new Error(`安装包上传未完成：state=${uploaded.state}`)
    if (uploaded.digest && uploaded.digest !== `sha256:${sha256}`) throw new Error(`远端 SHA-256 不一致：${uploaded.digest}`)
    console.log(`已上传资产 ${assetName}（${uploaded.size} 字节${uploaded.digest ? `，远端校验 ${uploaded.digest}` : '，远端暂未返回校验值'}）`)
    if (!uploaded.digest) console.warn('提示：GitHub 尚未返回该资产的 sha256 摘要，App 可能提示“缺少校验信息”，可稍后重试发布或等 GitHub 生成后再发布一次。')
  }

  // 3. update.json 清单
  const manifest = {
    version,
    versionCode,
    url: downloadUrl,
    size,
    sha256,
    notes,
    publishedAt: release.published_at ?? new Date().toISOString(),
    releaseUrl,
  }
  await putFile(api, owner, repo, 'update.json', `${JSON.stringify(manifest, null, 2)}\n`, `release: android ${version}`)
  console.log('已更新 update.json')

  // 4. 刷新 jsDelivr 缓存并等待生效（尽力而为），让 CDN 上的版本清单指向新版本。
  //    jsDelivr 的仓库镜像同步新提交有延迟，这里最多等 2 分钟；仍未生效也不影响发布：
  //    客户端会同时读取 raw.githubusercontent 清单并取更新时间较新的那份。
  try {
    const purgeUrl = `https://purge.jsdelivr.net/gh/${owner}/${repo}@main/update.json`
    const cdnUrl = `https://cdn.jsdelivr.net/gh/${owner}/${repo}@main/update.json`
    let cdnOk = false
    for (let i = 0; i < 24 && !cdnOk; i += 1) {
      if (i % 6 === 0) await requestRaw('GET', purgeUrl, { timeoutMs: 15_000 }).catch(() => {})
      await new Promise(resolveWait => setTimeout(resolveWait, 5000))
      try {
        const res = await requestRaw('GET', cdnUrl, { timeoutMs: 10_000 })
        cdnOk = res.status === 200 && JSON.parse(res.text).sha256 === sha256
      } catch {
        /* retry */
      }
    }
    console.log(cdnOk ? '已刷新 jsDelivr 缓存，CDN 清单已是新版本' : '已请求刷新 jsDelivr 缓存，CDN 镜像同步有延迟；客户端会优先采用已更新的 raw 清单')
  } catch {
    console.log('jsDelivr 缓存刷新失败（可忽略，稍后会自动过期）')
  }

  console.log('\n发布完成 ✅')
  console.log(`Release：${release.html_url ?? releaseUrl}`)
  console.log(`安装包：${downloadUrl}`)
  console.log(`App 端：设置 → 软件更新 → 检查更新 即可收到 v${version}`)
}

main().catch(error => {
  console.error(`\n发布失败：${error.message}`)
  process.exitCode = 1
})