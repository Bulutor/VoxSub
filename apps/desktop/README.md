# VoxSub Desktop

Electron + React + Vite 桌面端：导入视频、选择语言、启动任务、看队列进度；翻译完成后进入**字幕校准页**（源/目标双列对照、时间轴、原视频联动），点「生成文件」才产出四产物并预览。界面支持 **简体中文 / English / ไทย** 运行时切换。

> 当前 `release\win-unpacked` 是上一轮构建，**不包含**本轮的字幕校准页、待校准队列状态和删除任务文件夹；按约定先在开发版测试，通过后再重新打包。

## 截图

| 简体中文 | English | ไทย |
|---|---|---|
| ![](screenshot-zh.png) | ![](screenshot-en.png) | ![](screenshot-th.png) |

字幕校准页（左：泰语源文；右：中文译文；底部时间轴；右侧原视频联动）：![](screenshot-editor.png)

空译筛选：![](screenshot-editor-empty.png)

编辑 + 拆分后的校准页（保存状态、已修改统计）：![](screenshot-editor-edit.png)

校准后任务卡（产物按钮 + 重新校准）：![](screenshot-editor-export.png)

任务卡与产物预览：![](screenshot-job-zh.png) ![](screenshot-preview-zh.png)

模型选择与 ASR 模型：![](screenshot-model-zh.png) ![](screenshot-asr-zh.png)

性能与预热：![](screenshot-zh.png) ![](screenshot-performance-asr-zh.png)

## 开发运行

```powershell
cd D:\learn_\VoxSub\apps\desktop
npm install
npm run dev
```

生产构建 + 启动：

```powershell
npm run build
.\start.ps1
```

`start.ps1` 会清掉 `ELECTRON_RUN_AS_NODE=1`，缺依赖时安装，缺 `dist` 时构建。

## 分发

当前可用交付是已解包的 `win-unpacked`，里面已经预置了 ASR 模型：

| 产物 | 路径 | 说明 |
|---|---|---|
| 启动快捷方式（推荐） | `release\win-unpacked\VoxSub 启动.lnk` | 带 `--no-sandbox`，双击即可 |
| 启动脚本 | `release\win-unpacked\启动VoxSub.cmd` | 同上，适合排查 |
| 应用 exe | `release\win-unpacked\VoxSub.exe` | 真实 Electron 主程序；当前机器的 Chromium sandbox 会闪退，请用上面的快捷方式/脚本，或手动加 `--no-sandbox` |
| 旧便携单文件 | `release\_old\VoxSub-0.1.0-x64-1850.exe` | 旧版本，不含本次模型/预览改动，仅留档 |

构建命令：

```powershell
npm run dist:dir    # 生成 release\win-unpacked
```

`npm run dist`（portable 单文件）在本机需要额外下载 winCodeSign/NSIS，当前环境未作为交付；`win-unpacked + 启动脚本` 已验证可打开窗口。

## 启动

1. 双击 `release\win-unpacked\VoxSub 启动.lnk`。
2. 如果 Windows 拦截快捷方式，双击 `启动VoxSub.cmd`。
3. 首次任务会在数据目录自动创建 `jobs`、`models`、`logs`；ASR 模型已预放到 `win-unpacked\.voxsub-data\models\faster-whisper`。

> 直接双击 `VoxSub.exe` 时，如果 Chromium sandbox 在当前 Windows 配置下起不来，会闪退；这不是应用逻辑错误，启动器加 `--no-sandbox` 即可。

分发包已内置：

- FFmpeg 9.0.1（`ffmpeg.exe` / `ffprobe.exe`）
- Python 3.12 便携运行时 + venv site-packages
- `faster-whisper` ASR worker
- CUDA 12 的 `cublas` / `cudnn` DLL（GPU ASR 用，约 1.9 GB）
- `translator-core`（ESM 源码，`extraResources`）

**没有内置**：Ollama 模型（本机统一放在 `D:\ollama_models`）、faster-whisper 模型（首次 ASR 时下载到数据目录）和 Qwen3-ASR 权重（首次在模型面板点“下载”后放到 `<数据目录>\models\qwen3-asr-1.7b`）。Qwen3-ASR 还需要单独的 `.venv-qwen-asr` Python 环境，打包版不带这个环境。

> 顶部“Ollama 已连接 / 启动 Ollama / 安装 Ollama”按钮只负责**服务**：已安装但没启动时调用 `ollama.exe serve`；完全没装时下载官方 `OllamaSetup.exe` 并打开安装器（会弹 UAC）。它不会自动 pull 翻译模型，模型仍需自行下载。

## 模型位置

| 类型 | 位置 | 当前内容 |
|---|---|---|
| 翻译模型（Ollama） | `D:\ollama_models` | `qwen3.5:4b` 3.1 GB、`demonbyron/HY-MT1.5-7B:Q4_K_M` 4.3 GB、`translategemma:4b` 3.1 GB、`gemma3:4b` 3.3 GB |
| 语音识别（faster-whisper） | `<数据目录>\models\faster-whisper` | `small` 464 MB、`medium` 1.4 GB、`large-v3` 3.0 GB（本机已预下载） |
| 语音识别（Qwen3-ASR） | `<数据目录>\models\qwen3-asr-1.7b` | 约 4.4 GB，需先点“下载”；文字用 Qwen3-ASR，时间轴用 faster-whisper 分段 |

数据目录：便携版是 exe 旁边的 `VoxSubData`；`win-unpacked` 是 exe 旁边的 `.voxsub-data`；也可用 `VOXSUB_DATA_DIR` 覆盖。

应用里的三个模型按钮（初翻 / 抽检 / 语音识别）会显示每个模型的实际目录、模式、大小和下载状态，底部可直接打开模型文件夹。

### Qwen3-ASR 1.7B（可选后端）

Qwen3-ASR 是新增的语音识别选项，和 faster-whisper 并存：

- 文字识别用 Qwen3-ASR-1.7B；它的官方强制对齐模型不支持泰语，所以**字幕时间轴仍由 faster-whisper 分段提供**（默认 `medium`）。
- 模型卡片会标注“Qwen 文本 + whisper 时间轴”，并显示约 4GB 显存、首次约 4.4GB 下载。
- 它不支持常驻预热；任务开始时自动加载，约需 4GB 显存，因此在 8GB 卡上开始任务前会先释放 Ollama 翻译模型。
- 运行环境需要单独的 Python venv（本机为 `.venv-qwen-asr`）；缺少时模型卡片会显示“Qwen 环境未装”。安装示例：

```powershell
cd D:\learn_\VoxSub
py -3.12 -m venv .venv-qwen-asr
.venv-qwen-asr\Scripts\python.exe -m pip install torch --index-url https://download.pytorch.org/whl/cu128
.venv-qwen-asr\Scripts\python.exe -m pip install qwen-asr==0.0.6 faster-whisper==1.2.1
```

下载模型：打开“语音识别”模型面板 → Qwen3-ASR 1.7B → 下载；或：

```powershell
.venv-qwen-asr\Scripts\python.exe python\qwen-asr-worker\transcribe_qwen.py --download-only --qwen-dir models\qwen3-asr-1.7b
```

> 本轮验证环境已装好 `.venv-qwen-asr`（torch 2.11 + CUDA 12.8 + transformers 4.57.6），Qwen3-ASR 权重已下载；5 秒英文样片和 45 秒泰语片段均跑通，15 分钟全片未跑。

## 性能与预热

模型栏下方是“性能与预热”面板，默认折叠，标题栏用圆点显示初翻/抽检/ASR 的状态；展开后是 4 张状态卡和操作按钮。

| 状态 | 含义 | 什么时候操作 |
|---|---|---|
| 已预热 · 剩余 1h59m | 模型已在 Ollama 显存里 | 不需要操作，直接跑任务 |
| 冷却中 | 模型已卸载或保活到期 | 点“预热当前任务” |
| 加载中 | 正在读模型 | 等它结束 |
| 已加载 · cuda | 常驻 ASR 进程里有模型 | 可直接跑任务 |
| 未启动 | ASR 进程还没拉起 | 点“加载 ASR” |

操作：

- **预热当前任务**：只预热当前任务会用到的翻译模型（初翻 + 抽检；抽检为自动且源语言也自动时只预热初翻）。**首次打开应用、Ollama 重启、保活到期、切换模型后**点一次即可，连续多个视频不用每个都点。
- **8 GB 显存只能热一个**：Qwen3.5 4B（约 3.3 GB）+ HY-MT1.5 7B（约 4.3 GB）合计约 8.6 GB，超过 8 GB 显存。手动预热会优先保留初翻模型；任务则在初翻结束后、抽检开始前再加载 HY-MT，串行切换，不并行加载。状态显示“部分预热 1/2”是硬件限制，不是故障。
- **Ollama 保活**：默认 2 小时，可切 4/8 小时或永久；到期状态自动变“冷却中”。
- **加载 ASR / 释放 ASR 显存**：ASR 进程常驻，模型默认保留 10 分钟；点“释放”可立即让出显存给 HY-MT/large-v3。开始翻译前，如果抽检是 HY-MT 或估算显存超过 6.8 GB，任务会自动释放 ASR。
- **按需预热**：默认勾选，只加载当前任务模型；取消勾选会预热全部已安装模型，8 GB 显存下很容易 OOM，不建议。

模型预热/ASR 常驻都不改变翻译质量，只改变“第一次任务要等多久”。

## 开发版测试流程

1. 关闭旧的打包版 VoxSub（避免抢 `11434`/数据目录）。
2. 确保 Ollama 在运行；如果要测 GPU ASR，开发版现在会自动优先用 `apps/desktop/resources/python/python.exe`（内置 CUDA），不需要额外设 `VOXSUB_ASR_PYTHON`。
3. 启动开发版：
   ```powershell
   cd D:\learn_\VoxSub\apps\desktop
   npm run dev
   ```
   或者更接近打包行为：
   ```powershell
   npm run build
   npm start
   ```
4. 在 UI 里逐项检查：
   - 点“性能与预热”，确认初翻显示“已预热 · 剩余 …”；
   - 点“预热当前任务”，观察按钮变“预热中…”，完成后 Toast 显示“新加载 X 个，已热跳过 Y 个”；
   - 点“加载 ASR”，确认 ASR 状态变“已加载 · cuda”，再点“释放 ASR 显存”，确认变“冷却中”；
   - 点“1–5 分”预设，确认初翻 Qwen、抽检 Qwen、ASR medium、硬字幕同时生效；
   - 用 `packages\translator-core\test\fixtures\asr-en.mp4` 跑一次 en→zh，预览 01 应看到 2 条字幕；
   - 连续跑第二个任务，确认 ASR/翻译不需要重新加载（状态仍为已预热/已加载）；
   - 点“刷新状态”，确认剩余时间在减少。
5. 日志：开发版 `logs\main.log`；核心 CLI 的测试可用 `node --test`。
6. 测试通过后再打包，不要提前跑 `npm run dist:dir`。

## 数据目录

打包版按以下顺序选择可写目录：

1. `VOXSUB_DATA_DIR`
2. portable 的 `VoxSubData`（exe 旁边）
3. 安装目录 `.voxsub-data`
4. `%LOCALAPPDATA%\VoxSub`
5. `%APPDATA%\VoxSub`
6. `D:\VoxSubData`

本机 DSH 下 Electron 只能写工作区，因此 `win-unpacked` 会自动落到 `.voxsub-data`。可用 `VOXSUB_DATA_DIR` 强制。

队列持久化在数据目录的 `jobs\queue.json`；重启后已完成任务保留，运行中任务标记为 `failed: interrupted by app restart`。

## 当前功能

- 拖拽/选择视频（MP4/MKV/MOV/AVI/WebM）。
- 源语言（自动/中/泰/日/韩/英）与目标语言。
- 初翻/抽检模型按钮：从已安装的 Ollama 模型里选，默认 Qwen 初翻、按语言对自动抽检；可选“关闭抽检”。
- 抽检重译：只重译有标记 / 全部 / 关闭；进度条在抽检阶段不再回退。
- Ollama 服务：顶部状态按钮检测/启动已安装服务；未安装时下载官方安装包并打开安装器。
- 模型说明：初翻/抽检/ASR 卡片直接标注“擅长 / 适用 / 不推荐”，三语。
- 术语表：可选“原词=译词”，批处理和抽检提示都会强制统一术语。
- ASR 漏段补偿：默认开启，检测 >8 秒空档并用无 VAD 二次转写补回；可在新建任务里关闭。
- 性能与预热：/api/ps 状态、预热当前任务、2 小时保活、常驻 ASR worker（10 分钟空闲释放/手动释放/任务前显存保护）、按需预热；8 GB 下按阶段串行切换初翻/抽检模型。
- 五档时长预设：`<1 分`、`1–5 分`、`5–10 分`、`10–30 分`、`30 分+`，一键套用 ASR/抽检/字幕方式。
- 字幕方式：硬字幕 / 软字幕；原语言字幕视频和软字幕视频在应用内会叠加对应 SRT，预览能逐句核对。
- 编码器：自动（GPU 优先）/ CPU / GPU；实际试编码后选择，失败回退 libx264（libx264 已改用 `veryfast` 提速）。
- 字幕样式：横屏 / 竖屏 / 电影。
- ASR：small/medium/large-v3（faster-whisper）+ Qwen3-ASR 1.7B（可选，泰语文字增强），CPU/CUDA/自动；本机 GPU 已可用。
- 任务队列：串行执行、实时阶段/百分比、取消；翻译完成后停在「待校准」，可点「校准字幕」或「直接生成」。
- 字幕校准页（全屏内嵌）：源语言/目标语言双列一一对应，点击任一侧锁定同一条；目标/源文都可改；每条时间可输入修改；底部时间轴可点击定位、拖动条或手柄改时间；支持插入、拆分、合并、删除字幕条；自动保存到 `work/translation.json`；筛全部/待处理/空译/已修改；右侧播放原视频并叠加当前条字幕；点「生成文件」才重建全部产物，完成后编辑器关闭。
- 待校准/导出/完成/已取消/失败任务都可以删除任务条，删除时连同 `jobs/<任务ID>`（已生成的视频、SRT、草稿、预览）一起删除，有二次确认。
- 空译兜底：批量缺条重试 → 单条重试（更高温度 + 纯文本）→ 仍空则用源文占位并标红，校准页可筛选出来逐条补。
- 泰语质量：批量更小（≤4 条/≤400 字符）、泰语专用提示词、`num_predict` 按泰语放大、相邻 ASR 重复前缀裁剪。
- HEVC 手机视频：准备阶段自动生成 720p H.264 预览代理（`work/preview.mp4`，仅校准页用，导出仍用原视频），Chromium 里不再黑屏。
- 产物：01 原语言字幕视频、02 翻译视频、03 原语言 SRT、04 翻译 SRT、`00_翻译配置.md`；可选 05 双语 SRT。所有视频和字幕都基于校准后的稿子重建（配置文件里带人工校准统计）。
- 三语 i18n：右上角切换，默认跟随系统语言。

## 验证

- Node 测试：`49/49` 通过（含队列持久化、待校准/导出状态、删除任务目录、取消、ASR 空档检测/合并、ASR 重叠裁剪、术语表解析、FFmpeg abort、编码器、样式、模型 profile、校准稿存储/差异、空译重试与回退）。
- 无字幕视频：`asr-en.mp4` → 中文，四产物 + `00_翻译配置.md` 通过。
- 有字幕轨视频：产物 1 与原视频 SHA-256 一致。
- 软字幕：`02_translated_softsub.mkv` 流为 h264/aac/subrip。
- GPU ASR：`small` / `medium` / `large-v3` 在 `cuda + float16` 下均成功（CTranslate2 4.8.5 + CUDA 12）。
- 5 分钟 360p 英文样片：
  - `medium` + Qwen 初翻 + Qwen 抽检 + 硬字幕：模型已热时 171 秒；Qwen 冷启动约 +62 秒。
  - `large-v3` + 关闭抽检 + 硬字幕：冷启动 287 秒（ASR 180 秒、Qwen 预热约 62 秒、翻译 42 秒、烧录 3 秒）。
  - 两条视频都生成 68 条字幕，硬字幕视频逐句可见。
- 预热/保活：
  - 预热 Qwen 后 `/api/ps` 显示 `until` 约 2 小时；面板显示“已预热 · 剩余 1h59m”。
  - 常驻 ASR `small` 首次加载 7 秒，第二次 0.24 秒，复用生效。
  - ASR 模型释放后显存从 6904 MB 降到 5009 MB（medium）。
  - 抽检 HY-MT 时任务日志出现 `released ASR VRAM`，没有 OOM。
- 原语言软字幕视频：应用内叠加 `03_original.srt`，6 秒样片的两句都能在 0–4.74 秒、4.74–5.98 秒分别看到。
- 便携 Python 运行时：`python.exe + site-packages` 跑 `small` 模型，英文识别 `p=0.9958`。
- ASR 漏段补偿：15 分钟泰语样片原 ASR 240 条、4 个 >33 秒空档；无 VAD 二次转写后 279 条，4 段全部补回（共 39 条）。
- Ollama 服务按钮：在 `127.0.0.1:11437` 实测，未启动时点击后成功 `ollama serve` 并变为“已连接”。
- Qwen3-ASR 环境：`.venv-qwen-asr` 中 `torch 2.11.0+cu128`（CUDA True）、`transformers 4.57.6`、`qwen_asr`、`faster-whisper` 均可导入；worker `py_compile` 通过。
- Qwen3-ASR 适配器：mock worker 验证 Node → Python → SRT/JSON；真实 1.7B 权重已下载（约 4.4GB），5 秒英文样片（2 条）和 45 秒泰语片段（6 条）均跑通，Qwen 文字 + whisper 时间轴正常。
- Qwen3-ASR 全任务：`asr-en.mp4` → Qwen ASR → Qwen 翻译 → 软字幕，`manifest.asr.backend=qwen3-asr`，`00_翻译配置.md` 显示“ASR 常驻：否（任务内加载）”。
- 删除记录：隔离队列 4 条 → 3 条，任务文件夹仍在磁盘上。
- 字幕校准页：用 56 条泰语/中文任务构造 review 状态，实测双列对齐、空译/待处理筛选、点击行定位、拆分（56 → 57 条）、修改后 1.2 秒自动保存、拖动时间轴条（0–2.667 秒 → 2–4.667 秒）、点「生成文件」确认空译后重新导出；`04_translated.srt` 第 1/2 条为拆分后的文本与时间，`01_original_with_subs.mp4` 的 mov_text 轨、`02_translated_softsub.mkv` 均基于校准稿重建，配置 md 显示“修改 4 条 · 时间调整 1 条 · 新增 1 条”。
- 删除任务：完成态点两次删除后，`jobs/<任务ID>` 目录消失，`queue.json` 只剩其他任务。
- HEVC 预览代理：`D:\images\tai-yu.mp4`（hevc 544×960）转 408×720 H.264 后校准页正常播放；转码前 `videoWidth=0` 会显示“无法在应用内播放”的提示。
- UI 截图：`screenshot-editor.png`（默认校准页）、`screenshot-editor-empty.png`（空译筛选）、`screenshot-editor-edit.png`（拆分 + 已保存）。
- 打包版：`win-unpacked\VoxSub.exe` 已打开窗口（`MainWindowTitle=VoxSub`）。

## 已知限制

- **GPU 编码在本机不可用**：驱动 581.57 只支持 NVENC API 13.0，FFmpeg 9 要求 610+；QSV/AMF 也不可用。自动会回退 libx264。升级驱动或换匹配的 FFmpeg 后即可用。
- 原语言字幕视频（01）仍是软字幕：外部播放器里的位置由播放器决定；应用内预览会叠加 SRT，位置固定到底部。要外部播放器也固定位置，需要改成硬字幕（会多一次转码）。
- NSIS 安装器在当前 DSH 环境被拒绝执行；zip/portable 是可用交付。
- 本机构建时 `win.signAndEditExecutable=false`，exe 没有代码签名/图标编辑；便携/zip 可用。
- 队列取消会杀 ASR/FFmpeg 进程树；翻译中的当前 Ollama 请求会等它返回后再停。
- 硬字幕布局固定两行；字幕样式只有三套预设，没有字体选择器。点「生成文件」会重新烧录整段视频，硬字幕任务要等一次完整转码；软字幕只是重新封装，很快。
- 校准页的视频预览读原视频；HEVC/其他 Chromium 不支持的编码会在准备阶段转 720p H.264 代理（超过 30 分钟不转，避免准备阶段等太久），导出仍用原视频，画质不受代理影响。
- 本轮之前生成的旧任务没有 `work/translation.json`，不能进入校准页，只能预览已有产物；重新跑一次即可获得校准能力。
- Ollama 模型统一在 `D:\ollama_models`；如果换机或删除该目录，应用里的模型按钮会显示未安装/不可用。
- 8 GB 显存无法同时保留 Qwen 与 HY-MT（约 8.6 GB）；任务按阶段串行加载，抽检前会短暂等待 HY-MT。
- “安装 Ollama”会下载官方安装器并打开，安装过程仍需用户在 UAC/安装向导里确认；应用不会静默安装。
- ASR 漏段补偿只处理 8 秒–180 秒的内部空档；超过 180 秒的音乐/演出段会跳过，且无 VAD 二次转写可能在纯音乐段产生幻听，建议对补回内容抽查。
- `00_翻译配置.md` 只对本次更新之后新跑的任务生成；旧任务没有这个文件。
- 删除任务记录会连同 `jobs/<任务ID>` 一起删除（含已生成视频/SRT/草稿/预览），路径必须位于 jobs 根目录内；删除正在运行/导出的任务前要先取消。
- 三语 UI 的泰语措辞建议由母语者再过一遍；模型说明已补泰语，其他旧面板缺失的键仍回退英文。
- Qwen3-ASR 1.7B 首次下载约 4.4GB，本机网络实测较慢；下载期间模型卡片会保持“未下载”，完成后才可选择任务。
- Qwen3-ASR 的时间轴来自 faster-whisper 分段，不是 Qwen 自己的强制对齐（其对齐模型不支持泰语）；字幕边界会带 whisper 的分段误差。
- `.venv-qwen-asr` 不进入 `release/win-unpacked`；便携版要使用 Qwen3-ASR 需要另行放置该环境并用 `VOXSUB_QWEN_ASR_PYTHON` 指向它。

## 目录

```text
apps/desktop/
  index.html
  vite.config.js
  package.json
  start.ps1
  scripts/dev-electron.mjs
  resources/ffmpeg/
  resources/python/
  src/main.cjs
  src/preload.cjs
  src/renderer/
    main.jsx
    App.jsx
    i18n.js
    presets.js
    time.js
    locales/{zh,en,th}.json
    components/{Header,Composer,Queue,JobCard,PreviewModal,ModelModal,SubtitleEditor,EditorTimeline}.jsx
    styles.css
  release/
```
