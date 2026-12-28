# 牛逼播放器 · 安卓端源码

**牛逼播放器** 安卓端（手机 / 平板竖屏影音播放器）：Kotlin 原生壳 + React / TypeScript 移动端界面。
内置软件更新、视频下载（离线缓存）、软件内浏览器（设备模拟：手机 / 平板 / 电脑）、视频平台网页入口与可编辑的内置脚本。

> 安装包与版本清单在公开更新库：**https://github.com/1048929690qq/NiubiPlayer**（Releases + `update.json`，不含源码）

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `android/` | 安卓原生工程（Gradle / Kotlin）：WebView 壳、本地代理、投屏、离线下载、内置脚本注入、设备模拟、更新器 |
| `android/app/src/main/java/app/panda/mobile/` | 原生代码：`MainActivity`、`WebSiteActivity`（软件内浏览器）、`DeviceEmulator`、`OfflineDownloads`、`AppUpdater`、`UserscriptInjector` 等 |
| `android/app/src/main/assets/userscript/` | 内置脚本（进入网站时自动运行，用户可在 App 内编辑） |
| `src/mobile/`、`src/renderer/`、`src/shared/`、`src/contract/`、`src/copy*.ts` | 移动端前端（React / TypeScript），由 `vite.mobile.config.ts` 打包到 `dist-mobile/`，再打进 APK 的 `assets/web/` |
| `scripts/publish-android-update.mjs` | 一键构建并发布到更新库的脚本（`npm run release:android`） |
| `tests/` | 单元测试（含更新模块 `tests/mobile-updates.test.ts`） |
| `versions.json` | 各端版本号；安卓版本号取 `android.version` / `android.versionCode` |

## 构建安卓安装包

前置：Node.js 18+、JDK 17、Android SDK（设置 `ANDROID_HOME`，或使用默认的 `%LOCALAPPDATA%\Android\Sdk`）。

```bash
npm install
npm run build:mobile          # 打包移动端前端到 dist-mobile/
cd android
./gradlew :app:assembleRelease   # 输出 android/app/build/outputs/apk/release/app-release.apk
```

- 正式版需要签名配置：在 `android/keystore.properties` 写入（该文件与 `.keystore` 不进仓库）

  ```properties
  storeFile=release.keystore
  storePassword=你的密码
  keyAlias=你的别名
  keyPassword=你的密码
  ```

- 没有签名配置时可先构建调试包验证：`./gradlew :app:assembleDebug`

## 发布新版本（自动上传更新库）

1. 修改 `versions.json`，把 `android.version` 和 `android.versionCode` 调大（例如 `1.2.23` / `23`）。
2. 在 `release-notes/android-<版本号>.md` 写更新说明。
3. 在项目根目录运行：

   ```bash
   npm run release:android -- --build --notes-file release-notes/android-1.2.23.md
   ```

   脚本会构建前端与 Release APK、创建 GitHub Release、上传 `NiubiPlayer-Android-<版本号>.apk` 并核对远端 SHA-256、更新 `update.json`、刷新 jsDelivr 缓存。已安装旧版的用户打开 App →「设置」→「软件更新」→「检查更新」即可升级。

   GitHub 凭据：优先读 `GH_TOKEN` / `GITHUB_TOKEN` 环境变量，否则使用本机 Git 凭据管理器里保存的 GitHub 登录。

## 测试与检查

```bash
npm run typecheck
npx vitest run tests/mobile-updates.test.ts
```

## 说明

- 应用名、界面、安装包、更新库均为“牛逼播放器”（GitHub 仓库地址与附件名只支持英文，使用拼音 `NiubiPlayer`）。
- 安卓包名保持 `app.panda.mobile` 不变，以便已装旧版的用户能覆盖升级；修改包名会导致无法覆盖安装。
- 桌面端 / TV / iOS 的源码目录（`src/main`、`tv/`、`ios/` 等）沿用上游工程结构，本仓库当前发布目标为安卓端。