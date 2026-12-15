# @voxsub/translator-core

VoxSub 的本地处理内核：

```text
SRT/视频
→ 内嵌字幕提取 或 faster-whisper ASR
→ Qwen3.5:4b 初翻
→ 校验（空译回退源文并标记，避免空字幕）
→ 除中→韩外，HY-MT 抽检重译
→ 断行/CPS/最小时长
→ 写入 work/translation.json（待校准）
→ 人工校准（桌面端双列 + 时间轴）
→ 四产物 + 可选双语 + 翻译配置
```

这是 CLI/任务内核，不含 Electron UI；桌面壳在 `apps/desktop`。

## 模型配置

模型是 `src/config.mjs` 里的完整 profile，桌面端也可以在任务级覆盖：

| id | Ollama tag | 模式 | 用途 |
|---|---|---|---|
| `qwen3.5-4b` | `qwen3.5:4b` | 批量 JSON | 初翻默认 |
| `hy-mt-7b` | `demonbyron/HY-MT1.5-7B:Q4_K_M` | 单条纯文本 | 抽检质量档 |
| `translategemma-4b` | `translategemma:4b` | 单条纯文本 | 可选英→中 |
| `gemma3-4b` | `gemma3:4b` | 批量 JSON | 兜底 |

`translateCues({ draftModel, reviewModel, keepAlive })`：
- `draftModel` 可以是 id 或完整 Ollama tag；
- `reviewModel=auto` 走盲测路由；`off` 关闭；其他值作为显式抽检模型；
- `keepAlive` 默认 `2h`，桌面端可切 4h/8h/永久；
- 未知 tag 会得到安全的 `chat-json` 兜底 profile，不会直接崩。

`runJob({ asrPersistent: true })` 会复用常驻 ASR 进程；模型默认保留 10 分钟，`releaseAsrSession()` 可手动卸载，`disposeAsrSession()` 在进程退出时调用。抽检是 HY-MT 或估算显存超过 6.8 GB 时，任务会在预热翻译模型前自动释放 ASR。

## 依赖

- Node.js >= 20
- 本地 Ollama，默认 `http://127.0.0.1:11434`
- `qwen3.5:4b`（初翻）
- `demonbyron/HY-MT1.5-7B:Q4_K_M`（除中→韩外抽检）
- 视频无字幕时需要 faster-whisper 虚拟环境，见 `python/asr-worker/README.md`


## 用法

### 只翻译 SRT

```powershell
node src/cli.mjs --input test/fixtures/zh-th.srt --target th --review flagged --bilingual
node src/cli.mjs --input a.srt --target zh --draft-model qwen3.5-4b --review-model qwen3.5-4b --review flagged
node src/cli.mjs --input a.srt --target zh --review off
```

### 无字幕视频：ASR + 翻译 + 布局

```powershell
node src/cli.mjs --input video.mp4 --target zh --asr-model medium --asr-device cuda --asr-compute float16 --bilingual
```

### 完整任务：四产物

```powershell
node src/job-cli.mjs --input video.mp4 --target th --source auto --burn hard --encoder auto --style landscape --draft-model qwen3.5-4b --review-model auto --keep-alive 2h --bilingual
node src/job-cli.mjs --input video.mp4 --target zh --asr-model medium --asr-device cuda --asr-compute float16 --asr-persistent
```

`job-cli` 走 `runJob = prepareJob + exportJob` 的兼容路径，自动用机器稿导出；桌面端在两者之间插入校准页。

输出：

```text
jobs/<job-id>/work/
  original.asr.srt            # ASR 原稿（清理重叠前缀后）
  translation.json            # 校准稿（编辑器与导出的唯一来源）
  translation.machine.json    # 机器原稿（对比/审计）
  prepared.json               # 准备上下文（模型、ASR、耗时、预览代理）
  preview.mp4                 # 仅 HEVC 等不可播编码时生成的 H.264 预览代理
  translated.srt / bilingual.srt
jobs/<job-id>/export/
  00_翻译配置.md              # 含人工校准统计
  01_original_with_subs.mp4  # 原语言字幕视频（基于校准后的源文本重新封装）
  02_translated_hardsub.mp4  # 翻译硬字幕视频；--burn soft 时为 02_translated_softsub.mkv
  03_original.srt
  04_translated.srt
  05_bilingual.srt           # 可选
  manifest.json              # calibration: edited/timeAdjusted/added/removed/empty
```

### 准备 / 导出两段式

```js
const prepared = await prepareJob({ input, targetLang: 'zh', ... });
// prepared.pending === true；此时 translation.json 已落盘
const result = await exportJob(prepared.jobDir, { allowEmpty: false });
```

- `prepareJob` 只做探测/ASR/翻译/布局，返回可 JSON 化的摘要，不生成视频。
- `exportJob` 重新读 `translation.json`，校验时间与空译（`allowEmpty` 控制），然后重建全部 SRT、两个视频、配置和 manifest。
- 校准稿中的 `edited` 与 `translation.machine.json` 的差异会写进配置和 manifest。

## 流程

1. `ffmpeg.mjs` 探测媒体；有文本字幕轨则抽取，否则走 ASR。
2. `asr.mjs` 调 Python `faster-whisper`。默认每个任务启动一次性进程；`persistent:true` 时复用常驻 daemon（模型保留 10 分钟，可手动 `unload`），GPU 模式会在 worker 里加载便携 Python 内的 CUDA 12 `cublas`/`cudnn`。
3. `cue-clean.mjs` 裁剪相邻 ASR 条的重复前缀（严格字符串前缀，避免同一句翻译两次）。
4. `job.mjs` 先按需释放 ASR 显存，再预热初翻/抽检模型（`num_ctx` 与真实请求一致，避免二次加载），然后调 `pipeline.mjs`：按任务选择的模型分批、JSON Schema、缺条修复/单条回退；空译先重试，仍空则回退源文并打 `source_fallback`；抽检可按语言对自动路由。
5. `layout.mjs`：按语言断行、两行平衡、CPS、最小时长/时长上限；不静默丢字。
6. `translation-store.mjs` 写 `translation.json` / `translation.machine.json`；桌面端校准后，`exportJob` 以 `translation.json` 为唯一来源重建四产物、可选双语、配置和 manifest；01 是软字幕（带 `subtitleFile` 供桌面端叠加预览），02 硬/软可选。
7. `ffmpeg.mjs`：实际试编码后选择 NVENC/QSV/AMF，失败回退 libx264（`veryfast`）；`styles.mjs` 提供横屏/竖屏/电影样式。HEVC 等 Chromium 不可播的输入会额外生成 `work/preview.mp4`（H.264/720p）供校准页预览。
8. `queue.mjs`：串行、JSON 持久化、AbortSignal 取消；新增 `review`（待校准）与 `exporting`（导出）状态，删除任务时连同任务目录一起删除。

## 设计约束

- 同一批绝不混不同目标语言；任务一次只处理一个方向。
- 专用翻译模型不硬套 JSON；HY-MT 走纯文本单条。
- 自动语种识别：视频用 Whisper，SRT 用文字脚本；日文纯汉字会判中文，需 `--source ja`。
- 断行是规则算法，不是 LLM；泰语用 `Intl.Segmenter`，CJK 做基本禁则。
- 空译不允许进入成品：批量缺条会重试，单条再重试一次更高温度 + 纯文本回退；仍空则填源文并标记，交给校准页处理。
- 校准稿 `translation.json` 是导出唯一来源；`translation.machine.json` 只用于差异统计，绝不参与导出。
- 硬字幕编码按 `auto|cpu|gpu` 选择；GPU 驱动/FFmpeg 不匹配时自动回退 libx264。
- 队列状态写入 `queue.json`；重启后运行中/导出中任务标记中断，已完成和待校准任务保留。
- 取消使用 AbortSignal + `taskkill /T /F` 杀 ASR/FFmpeg 进程树；翻译中的当前请求会等返回。
- 删除任务记录会先删除 `jobs/<任务ID>`，路径必须位于 jobs 根目录内；删除失败则保留记录。

## 测试

```powershell
node --test
```

当前 49 个测试：SRT/时间戳、5 语种识别、标签、布局、FFmpeg 探测/软封装/硬烧录/编码器/abort、队列持久化/取消/待校准/导出/删除目录、样式、翻译校验、模型 profile、校准稿存储与差异、ASR 重叠裁剪、空译重试与回退（本地假 Ollama）。
