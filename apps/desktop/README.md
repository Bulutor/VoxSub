# VoxSub Desktop（开发者说明）

Electron + React + Vite 桌面端。**安装、使用步骤、全部参数、AI chat 检查流程和带标注的截图请看仓库根目录的 [README.md](../../README.md)（[English](../../README.en.md)）**。本文只记录开发、构建与实现约定。

## 文件地图

```text
apps/desktop/
├─ build/logo.png / icon.png / icon.ico   新 logo 源图与多尺寸应用图标
├─ scripts/
│  ├─ dev-electron.mjs                    启动 Electron；开发时监听主进程源码并自动重启
│  ├─ electron-runtime.mjs                低完整性环境下复制 Electron 运行时
│  ├─ make-icon.py                        从 build/logo.png 生成 512 PNG + 多尺寸 ICO
│  └─ setup-runtime.ps1                   打开设置 → 运行环境向导（也随安装包分发）
├─ src/
│  ├─ main.cjs                            Electron 主进程、IPC、设置、环境准备
│  ├─ preload.cjs                         contextBridge API
│  ├─ runtime-layout.cjs                  目录/环境变量/输出目录校验（纯 Node，可单测）
│  └─ renderer/
│     ├─ App.jsx                          主界面状态与弹窗装配
│     ├─ components/{Header,SettingsModal,SetupWizard,AiChatReview,GlossaryUnify,...}.jsx
│     ├─ components/SubtitleStylePanel.jsx   整套译文字体/颜色/预设与位置面板
│     ├─ components/SubtitlePreviewOverlay.jsx  预览字幕样式、拖动、九宫格吸附
│     ├─ components/EditorResizeHandle.jsx   可拖动/可键盘操作的编辑器分栏分隔条
│     ├─ editorLayout.js                  三栏尺寸、最小边界、夹紧与全局持久化（纯函数，可单测）
│     ├─ subtitleTiming.js                时间轴留白/重叠/吸附/键盘微调规则（纯函数，可单测）
│     ├─ timelineLayout.js                字幕条紧凑高度、三轨分配与时间轴内容高度（纯函数，可单测）
│     ├─ languageNames.js                 五种已验证语言用 locale 标签，其他语言回退 ICU 本地化名称
│     ├─ locales/{zh,en,th}.json          界面三语
│     ├─ assets/logo.png                  头部 logo（来自 build/icon.png）
│     └─ styles.css
├─ resources/                             ffmpeg / python / ASR worker（不进 git，随 extraResources 打包）
└─ package.json                           electron-builder 配置
```

核心翻译/复核/AI chat 校验逻辑在 `packages/translator-core/src/`；测试在 `packages/translator-core/test/`。`packages/translator-core/src/subtitle-style.mjs` 是桌面预览与硬字幕导出共用的样式模型和 ASS 生成器；用户级编辑器说明见根目录 `docs/editor.md` / `docs/editor.en.md`。

## 开发运行

需要 Node.js 22.12+（锁文件中的部分构建依赖要求 `>=22.12.0`）。PowerShell（在 `apps\desktop` 下）：

```powershell
npm install
npm run dev        # Vite 热更新；主进程/preload/核心源码变化自动重启 Electron
npm run build      # 只构建 dist/
npm start          # 用已有 dist 启动 Electron（生产模式）
```

若临时目录受限导致 esbuild 报 `Access is denied`，先把 `$env:TEMP`、`$env:TMP` 指到可写目录再构建。

- 开发时 `dev-electron.mjs` 监听 `apps/desktop/src`（main/preload/runtime-layout）与 `packages/translator-core/src`，变化 300 ms 防抖后自动重启 Electron；如果先手动改了主进程代码，旧 Electron 进程不会装载新版本，需要重启 `npm run dev`。
- `src/renderer/locales/*.json` 由 Vite 插件触发整页重载，确保 i18next 拿到新语言资源而不是继续显示旧 key。
- 编辑器布局偏好的键是 `voxsub.editor-layout.v1`：值形如 `{ leftRatio: 0.58, timelineHeight: 208 }`，读取会做容错和边界夹紧，不进入任务草稿或导出数据。时间轴高度范围 192–520 px；每条字幕色块高 28 px，原文/译成对、最多三组显式轨道（共 6 行），空轨不显示。

## 打包

```powershell
npm run dist:nsis  # 输出 release\VoxSub-<version>-x64.exe（version 取自 package.json）
npm run dist:dir   # 仅生成 release/win-unpacked
```

- **打包前置资源**：`extraResources` 依赖 `apps/desktop/resources/ffmpeg`（`ffmpeg.exe`、`ffprobe.exe`）和 `apps/desktop/resources/python`（便携 Python、依赖库及 `asr-worker`、`qwen-asr-worker`）。这两个目录被 `.gitignore` 排除，需在本机提前准备，仓库脚本不会从零搭建它们。
- 改动受跟踪的 `python/asr-worker/transcribe.py`、`python/asr-worker/asr-daemon.py` 或 `python/qwen-asr-worker/transcribe_qwen.py` 后，打包前要把对应文件同步到 `apps/desktop/resources/python`，否则安装包仍带旧 worker。
- `build/icon.ico` 同时用于 `win.icon`、NSIS `installerIcon`/`uninstallerIcon`/`installerHeaderIcon`；`extraResources` 把 `icon.ico` 与 `scripts/setup-runtime.ps1` 放进安装包，`BrowserWindow` 通过 `resources\icon.ico` 使用新图标。
- `nsis.oneClick = false`、`allowToChangeInstallationDirectory = true`：用户可自选安装目录。
- `extraResources` 带 FFmpeg、便携 Python、translator-core；**不带 Ollama 与模型**，由首次使用的运行环境向导按需下载。
- 当前构建没有代码签名（SmartScreen 会提示）。

## 语言分层与实验性标识

- 语言能力范围集中在 `packages/translator-core/src/languages.mjs`：`ASR_LANGUAGE_CODES` 对齐 Faster-Whisper 1.2.1 的 100 个语言代码，`languageInfo(value)` 返回规范 `id`、显示名、原生名和 `verified`。`Intl.Locale` 与 `Intl.DisplayNames` 只做标签归一/显示，不能决定语言是否可翻；Electron 40 的 ICU 缺 `ba` / `bo` 名称，代码里有名称回退。
- 任务选项在核心入口统一归一（如 `EN` / `en-US` → `en`、`zh-Hans` → `zh`、`pt-BR` → `pt`、`spa` → `es`）；`prepareJob` 把规范代码用于字幕轨匹配、ASR 与复核路由，`translateCues` 另限制目标为五种已验证语言。实验性源语言由 `prepared.experimental` 传到队列 `job.result.experimental`、导出 manifest 与页面。
- 桌面端源语言下拉只包含 `auto/zh/th/ja/ko/en`；非五种源语言仅来自 `sourceLang=auto` 的 ASR 自动识别。`JobCard` 用 `job.result.sourceLang` 显示实际识别语言与“实验性”徽标；`SubtitleEditor` 与 `JobCard` 共用 `languageNames.js` 的 ICU 名称回退，三语 locale 只新增通用的实验性徽标/提示 keys。

## 启动 Ollama：为什么这么写

`main.cjs` 的 `startOllama()` 不再直接 `spawn(ollama.exe, ['serve'], { detached: true })`：

- Windows 上 `detached: true` 会给控制台子进程分配自己的控制台窗口，用户就看到命令框闪动。
- 去掉 `detached` 后窗口不闪了，但 Electron 的子进程会随主进程一起结束（实测应用退出后 `/api/version` 立即拒绝连接），下次点按钮又得重起。
- 现在的 `launchHiddenDetached()` 在 Windows 上用隐藏的 `powershell.exe -WindowStyle Hidden` 执行 `Start-Process -WindowStyle Hidden`：PowerShell 自身由 `windowsHide: true` 隐藏，Ollama 独立存活且没有可见窗口。测试过应用退出后服务仍可用。
- 顶部按钮：已在线 → 直接返回；已安装未运行 → 静默启动；**未安装不再下载安装器，而是返回 `needsInstall`，渲染层打开“运行环境准备向导”**，由用户核对 URL 与路径并确认后再下载便携版 Ollama zip。

## 设置与产出目录

- 设置文件：`<APP_DATA>/settings.json`（开发版在仓库根目录，已在 `.gitignore` 中）。字段：`outputDir`、`outputDirHistory`。
- 默认产出目录：安装包 `<安装目录>\output`；开发版 `<仓库>\.voxsub-data\output`。`VOXSUB_JOBS_DIR` 可覆盖默认值（测试/截图夹具用）。
- `currentOutputDir()` 是新建任务与导出使用的根目录；`job:add` 把 `outRoot` 设为当前目录。**已有任务在队列记录里保留自己的 `jobDir`/`outRoot`，不会被搬迁**。
- 新任务的任务文件夹由 `jobFolderName()` 生成为 `YYYYMMDD-HHMMSS-原上传文件名（不含扩展名）`，只替换 Windows 不允许的字符、末尾点/空格，并按 80 字截断；`createUniqueJobDir()` 在目录已存在时依次追加 `-2`、`-3`，不再加随机4位码。`exportJob()` 仍固定写入 `<jobDir>/export`：重新生成会通过暂存替换刷新同一目录，不新建历史版本；已有旧任务目录不改名。
- 队列文件仍放在 `<APP_DATA>/jobs/queue.json`（或 `VOXSUB_JOBS_DIR` 目录），避免改目录后任务列表消失。
- `JobQueue` 新增 `allowedRoots`（数组或函数）。`main.cjs` 传入 `jobRootHistory`：当前输出目录 + 历史目录 + 旧 jobs 根目录；删除/重试/读取草稿/预览文件都用它校验路径。`allowedFile()`、`jobDirOf()` 也改成动态根目录。
- 设置 IPC：`dialog:pickOutputDir`、`settings:get`、`settings:setOutputDir`、`settings:resetOutputDir`。保存前 `runtime-layout.cjs` 的 `validateOutputDir()` 检查绝对路径、是否目录、是否可写。

## 运行环境（tools / models / 环境变量）

`runtime-layout.cjs`：

- `resolveRuntimeDirs({packaged, installDir, workspace, appData})`：安装版用 exe 所在目录（即用户选择的安装目录）；**不可写时回退到 APP_DATA** 并返回 `fallback: true`，设置页会提示；开发版用仓库根目录。
- `runtimeDirs` → `tools/` 与 `models/`；`runtimeEnvDefaults()` 给出默认 `OLLAMA_MODELS`、`VOXSUB_ASR_MODEL_DIR`、`VOXSUB_QWEN_ASR_MODEL_DIR`、`HF_HOME`。`main.cjs` 启动时只在这些变量 **尚未设置** 时写入 `process.env`，并把 `<tools>/ollama` 加到 `PATH` 前。**不会写入系统/用户级环境变量。**
- 安装版环境变量在 `app.whenReady` 之前应用；FFmpeg/Python 仍来自 `resources/`。
- 设置与向导显示的 `ollamaModelsDir`、`asrModelDir` 等是实际生效的路径（系统里原有 `OLLAMA_MODELS` 会被沿用）。

安装向导的实现（`main.cjs`）：

| 能力 | 实现 |
|---|---|
| 计划 | `setupPlan()`：`ollamaStatus()` + `listAsrModels()` + `config.MODELS`，返回 `components`（每种组件含 `url`、`target`、`installed`、`selected`、`recommended`）和 `environment`。Ollama 在线时，翻译模型是否就绪只认 `/api/tags` 返回的标签；离线时才回退检查 manifest 目录。 |
| 执行 | `setupRun({ ids, consent: true })`：必须有用户确认；按顺序安装 Ollama zip → 拉模型 → 下载 ASR。进度发到 `setup:progress`。 |
| 下载 Ollama | `installOllamaPortable()`：`net.fetch` 下载官方 `https://github.com/ollama/ollama/releases/latest/download/ollama-windows-amd64.zip`（也可用 `VOXSUB_OLLAMA_ZIP_URL` 覆盖）到 `<tools>/.downloads`，用系统 `tar.exe` 解压到 `<tools>/ollama`，成功删 zip。**用 `net.fetch` 而非 Node 的 `fetch`**：前者使用 Windows 证书库，能在有受管根证书的机器上访问 GitHub（本机实测 Node fetch 报 `unable to verify the first certificate`，`net.fetch` 200）。 |
| 拉翻译模型 | `pullOllamaModel()`：POST `/api/pull`（`stream: true`），解析 NDJSON，发百分比进度。 |
| 下载 ASR | 复用 `downloadAsrModel(id)`（faster-whisper worker），落盘到 `VOXSUB_ASR_MODEL_DIR`。 |
| 安全 | 下载前在向导界面展示 URL 与保存路径并要求勾选确认；不修改系统环境变量；Ollama 便携版不弹安装器、不需要 UAC。 |

可选 Qwen3-ASR 1.7B 需要额外 Python 环境：开发版默认 `.venv-qwen-asr\Scripts\python.exe`，打包版默认 `resources\qwen-asr\python.exe`；可用 `VOXSUB_QWEN_ASR_PYTHON` 覆盖，worker 用 `VOXSUB_QWEN_ASR_WORKER` 覆盖。模型面板下载权重前会先检查该环境，缺少时直接报错，因此要先安装环境。环境至少需满足 `transcribe_qwen.py` 导入的 `qwen_asr`、PyTorch、`faster-whisper`、`soundfile`、PyAV 等依赖；文本由 Qwen 生成，时间轴仍由 faster-whisper `medium` 生成，因此还需要该权重。安装向导只提供 Faster-Whisper 系列，不创建 Qwen 的 Python 环境；该后端不参与界面自动语言预检、ASR 漏段补偿或常驻预热。

## 测试与截图

```powershell
# 在仓库根目录
npm test --prefix packages/translator-core -- --test-concurrency=1
```

- `languages.test.mjs`：100 个 ASR 代码、已验证五种不变、`ba` / `bo` 名称回退、大小写/地区/旧别名归一、`und` 等无效代码拒绝；`desktop-language-names.test.mjs` 验证桌面本地化名称回退。
- `job-experimental.test.mjs` / `pipeline.test.mjs`：实验性源语言的准备与导出标记、自动复核跳过、显式复核模型、非西语通用路径、五个已验证语言提示词 golden 快照、大写标签归一与同语种/非法代码拒绝。
- `runtime-layout.test.mjs` 覆盖安装目录/回退/环境变量默认值/输出目录校验；`queue.test.mjs` 覆盖输出目录切换后的旧根任务访问。
- 界面截图走 `VOXSUB_SCREENSHOT=1` + `VOXSUB_SCREENSHOT_PATH`；`VOXSUB_SHOT_CLICK_SELECTOR`（用 `|` 分步点击）、`VOXSUB_SHOT_EVAL` 可打开设置/向导/校准页。截图前用 `VOXSUB_JOBS_DIR` 指向只含仓库测试素材的演示队列（不要把真实任务截图放进公开仓库）。
- 全量测试默认并发运行时，`asr-session.test.mjs` 的超时用例可能争抢计时资源而偶发失败；README 中的命令加 `--test-concurrency=1` 串行执行（相关用例单独运行也通过）。

## 其他已知限制

- 8 GB 显存通常不能同时驻留 Qwen3.5 4B 与 HY-MT1.5 7B；任务会串行切换。
- GPU 编码不可用时自动回退 libx264。
- 安装包未签名；仅提供 Windows x64。
- 本地 `docs/benchmarks/`、`docs/verification/` 和 `.tmp-*` 等测试/研究产物已在 `.gitignore` 中，属于本机开发资料，不随仓库发布。
