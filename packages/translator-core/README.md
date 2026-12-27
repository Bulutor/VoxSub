# @voxsub/translator-core

VoxSub 的本地处理内核：

```text
SRT/视频
→ 内嵌字幕提取 或 faster-whisper ASR（词级时间戳）→ 按首末词定界 → VAD 边界校准
→ Qwen3.5:4b 初翻（或所选纯文本模型）
→ 确定性校验（数字/术语/受保护 token/重复/脚本等）
→ 质量抽检：规则标记 + 高风险句 + 分层随机样本 → HY-MT 候选
→ 候选再审校：只在减少标记且不新增问题时替换初稿；分歧记 review_conflict
→ 断行 + CPS/最小时长/时长上限标记（不改时间）
→ 写入 work/translation.json（待校准）
→ 人工校准（桌面端双列 + 时间轴）
→ 多选产物（硬/软字幕视频、原语言/双语视频、SRT）+ 配置与 manifest
```

这是 CLI/任务内核，不含 Electron UI；桌面壳在 `apps/desktop`。

## 模型配置

模型是 `src/config.mjs` 里的完整 profile，桌面端也可以在任务级覆盖：

| id | Ollama tag | 模式 | 用途 |
|---|---|---|---|
| `qwen3.5-4b` | `qwen3.5:4b` | 批量 JSON | 初翻默认 |
| `hy-mt-7b` | `demonbyron/HY-MT1.5-7B:Q4_K_M` | 单条纯文本 | 复核质量档（auto 对所有支持方向） |
| `translategemma-4b` | `translategemma:4b` | 单条纯文本 | 可选英→中 |
| `gemma3-4b` | `gemma3:4b` | 批量 JSON | 兜底 |

`translateCues({ draftModel, reviewModel, reviewMode, keepAlive, reviewSampleRate, reviewSampleSeed, reviewStratumMs })`：
- `draftModel` 可以是 id 或完整 Ollama tag；
- `draftModel` 的 `mode=plain-per-cue` 时按单条纯文本 `/api/generate`（HY-MT、TranslateGemma），否则走批量 JSON `/api/chat`；
- `reviewModel=auto` 只对五种已验证语言对先解析为 HY-MT；`off` 关闭；其他值作为显式复核模型；识别出源语言之前（`sourceLang=auto`）不预热复核模型；
- `reviewMode=flagged` 是质量抽检：有校验标记或高风险信号的条目 100% 送复核，其余按开始时间每 5 分钟分层、可复现随机抽检 15%（`reviewSampleRate`，默认 0.15；`reviewSampleSeed`/`reviewStratumMs` 可覆盖）；`all` 送所有条目；`off` 关闭；
- 复核候选重新执行同样的校验：必须无硬失败、无新增 flag、且比初稿少 flag 才会替换初稿；无校验命中但候选与初稿相似度低于 0.6 时保留初稿并加 `review_conflict`；结果、原因、相似度、候选文本写入每条 cue 的 `review` 字段，`summary.reviewPolicy` 记录覆盖数和抽样种子；
- `keepAlive` 默认 `2h`，桌面端可切 4h/8h/永久；
- 未知 tag 会得到安全的 `chat-json` 兜底 profile，不会直接崩。

`runJob({ asrPersistent: true })` 会复用常驻 ASR 进程；模型默认保留 10 分钟，`releaseAsrSession()` 可手动卸载，`disposeAsrSession()` 在进程退出时调用。每次 ASR 前会先卸载驻留的 Ollama 翻译模型（否则上一条任务的 HY-MT 2h 保活会占住显存，导致下一条 large-v3 加载 OOM，已在 24 条试点中复现并修复）。抽检是 HY-MT 或估算显存超过 6.8 GB 时，任务会在预热翻译模型前自动释放 ASR。常驻 worker 的 ready/请求超时会丢弃并终止旧进程、下一请求自动重启；取消会立即拒绝本次请求并杀掉进程树，Qwen 临时目录由 Node 在子进程关闭后清理。

## 语言分层：已验证 + 实验性旁路

- `config.mjs` 的 `LANGS` / `SUPPORTED_LANGS` 仍是原来五种（`zh` / `th` / `ja` / `ko` / `en`）**已验证**语言；不新增按语种硬编码的提示词或界面文案，只增加通用的“实验性”徽标与提示。`REVIEW_BY_PAIR` 未扩展。
- `languages.mjs` 的 `ASR_LANGUAGE_CODES` 对齐随包 Faster-Whisper 1.2.1 的 100 个返回代码，作为“ASR 能识别”的能力范围；`Intl.Locale` / `Intl.DisplayNames` 只负责标签归一和显示名，不再决定语言是否可翻译。`languageInfo(value)` 返回 `{ id, code, name, native, verified }`：`id` 是后续管线使用的规范 ASR 代码，已验证语言的 `code` 保持原 `LANGS` 值以锁定提示词，实验性语言保留归一后的显示 tag（如 `pt-BR` → `id: pt`、`name: Brazilian Portuguese`）。ICU 暂缺的 `ba` / `bo` 有名称回退；`und`、`mul`、`zxx` 与未知/畸形代码返回 `null`。
- 语言标签在 `cli.mjs`、`prepareJob`、`translateCues` 入口归一化到 `id`（不分大小写、地区/文字变体与旧别名，如 `EN` / `en-US` → `en`，`zh-Hans` → `zh`，`pt-BR` → `pt`，`spa` → `es`，`jv` → `jw`）；已验证语言的变体仍进入相同提示词、自动复核映射与同语种校验。`prepareJob` 把规范代码传给 ASR 和字幕轨匹配；`translateCues` 还要求目标为五种已验证语言之一。
- 视频的 `sourceLang=auto` 在 ASR 识别后取规范化 `sourceLang`；识别结果不在已验证五种内时进入通用旁路：同一套提示词模板 + 动态语言名，写入实验性警告，`prepared.experimental=true`。`prepareJob`、`exportJob`（结果与 manifest）、配置 md 都带该标记；CLI / `job-cli` 可用 `--source <code>` 显式指定实验性源语言，桌面端则将结果归一为 `sourceLang` 后显示本地化名称和“实验性”徽标。
- 实验性源语言的 `reviewModel=auto` 解析为空时不再报 “no review model resolved”，而是**跳过自动复核并追加警告**；`reviewMode=off` 仍完全跳过复核，显式指定 `reviewModel`（如 `hy-mt-7b`）且复核方式不是 `off` 时仍会复核。目标语言仍只接受已验证的五种。
- 为五个代表语言对保存了默认 Qwen 系统提示词逐字快照（`test/fixtures/pipeline-prompts-golden.json`，覆盖 `zh→en` 与四种语言到 `zh`），并由 `pipeline.test.mjs` 用大写源/目标标签验证归一化后提示词仍逐字相同。
- 内嵌文本字幕的 `detectLanguage()` 仍是原五种文字脚本检测（西语等拉丁文字会被当英语）；有内嵌文本轨时会优先使用它，不会自动改走 ASR。桌面端无法手选非五种源语言，显式 `--source es` 等入口属于核心 CLI / `job-cli`；选择内嵌轨时需确保轨标签与指定语言匹配。CLI 的 `--dry-run` 仅支持 SRT，规则相同。

## 依赖

- Node.js >= 20
- 本地 Ollama，默认 `http://127.0.0.1:11434`
- `qwen3.5:4b`（初翻）
- `demonbyron/HY-MT1.5-7B:Q4_K_M`（auto 复核）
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

### 完整任务：从准备到导出

```powershell
node src/job-cli.mjs --input video.mp4 --target th --source auto --burn hard --encoder auto --style landscape --draft-model qwen3.5-4b --review-model auto --keep-alive 2h --bilingual
node src/job-cli.mjs --input video.mp4 --target zh --asr-model medium --asr-device cuda --asr-compute float16 --asr-persistent
```

`job-cli` 走 `runJob = prepareJob + exportJob` 的兼容路径，自动用机器稿导出；桌面端在两者之间插入校准页，并按弹窗勾选传入 `artifacts`。CLI 不传选择时保留历史全量行为（原/译字幕视频、原/译 SRT，`--bilingual` 再加双语 SRT）；`06_bilingual_hardsub.mp4` 等新产物由桌面端选择生成。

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
  06_bilingual_hardsub.mp4   # 桌面端选择双语视频时生成（始终烧录原文+译文）
```

### 准备 / 导出两段式

```js
const prepared = await prepareJob({ input, targetLang: 'zh', ... });
// prepared.pending === true；此时 translation.json 已落盘
const result = await exportJob(prepared.jobDir, { allowEmpty: false });
```

- `prepareJob` 只做探测/ASR/翻译/布局，返回可 JSON 化的摘要，不生成视频。
- `exportJob` 重新读 `translation.json`，校验时间与空译（`allowEmpty` 控制），然后按 `artifacts` 选择重建 SRT、视频、配置和 manifest；未选择的历史 VoxSub 产物会在整体替换前清理，无关文件保留。
- 校准稿中的 `edited` 与 `translation.machine.json` 的差异会写进配置和 manifest。

## 流程

1. `ffmpeg.mjs` 探测媒体；有文本字幕轨则抽取，否则走 ASR。
2. `asr.mjs` 调 Python `faster-whisper`。默认每个任务启动一次性进程；`persistent:true` 时复用常驻 daemon（模型保留 10 分钟，可手动 `unload`），GPU 模式会在 worker 里加载便携 Python 内的 CUDA 12 `cublas`/`cudnn`；worker 的 stdout/stderr 按 UTF-8 流式解码，空文本片段不入 SRT。默认启用词级时间戳（`word_timestamps=True`）；一次性 worker 的 JSON 摘要与常驻 daemon 的结果都返回每段 `words`（`start`/`end` 秒 + `word`），Qwen worker 的 `medium` Whisper 轴也返回 `words`。
3. `asr-words.mjs` 把原词级数据写到 `work/asr-words/words.json`，用每条字幕首词开始/末词结束核对并重设 SRT 的 `startMs`/`endMs`，每条改动写到 `work/asr-words/report.json`；有改动时备份 `work/original.asr.pre-word.srt`。纯函数 `applyWordTimestamps` 不按空格分词（泰语/中文子词直接使用 Whisper 的 `words` 顺序），并在词边界越过相邻条时夹回邻条边界。faster-whisper 1.2.1 一旦开启 `word_timestamps`，`seg.start/end` 通常已经是首末词（`vad_filter=False` 的 Qwen 轴实测也一样），因此 Node 通常记录 `adjusted:0`（已对齐）；词级数据仍完整保存并参与核对。
4. `asr-quality.mjs` 给恢复候选设门槛：`no_speech_prob ≤ 0.5`、`avg_logprob ≥ -1.0`、压缩比不过高，并检查文本脚本（如 zh 不得出现假名或拉丁占比过高）。worker 的 `build_row()` 输出 `avg_logprob / no_speech_prob / compression_ratio`。`asr-gaps.mjs` 的 VAD 漏段补偿先按词级定界再按这套门槛过滤候选，拒绝计数写入 `gapFill.rejected`。
5. `asr-boundaries.mjs` 细粒度 VAD 向内裁掉每句首尾多余静音（`work/asr-boundaries/report.json`、`work/original.asr.pre-boundary.srt`）。
6. `asr-gap-rescue.mjs` 盲区补扫：找字幕覆盖时间线上的长空档（默认 ≥5s），用 12s 窗口 / 10s 步长重叠、`vadFilter:false` 重识别，经 `asr-quality` 过滤和 250ms 合并后写回；Qwen 后端用 `medium` 时间模型。
7. `asr-word-gap-repair.mjs`：对 `words` 内部间隔 ≥800ms 的 cue，取末尾词组前 800ms / 后 600ms 的短窗口 `vadFilter:false` 重识别，整条相似度 ≥0.75 才进入时间写回；新起点还要受细粒度 VAD 约束：`max(恢复首词起点, 窗口内最早 VAD 语音起点 - 80ms)`。窗口内没有任何 VAD 语音就跳过（`skipped.no_vad_speech`）并保留修复前时间；报告 `work/asr-word-gap-repair/report.json`。job 优先复用 `work/asr-boundaries/speech.json` 的扫描结果，未传时 worker 自己用同样的细粒度参数补扫。
8. `cue-clean.mjs` 先裁相邻 ASR 条重复前缀，再 `mergeShortCues` 合并翻译前的触发短句（短于 800ms 且与下条间隔 ≤800ms、合并后 ≤3500ms 且在语言字数上限内）；报告 `work/asr-short-merge/report.json`。
9. `asr-tail-pad.mjs`：在短句合并之后、翻译之前，对所有最终源 cue 统一补尾部停留。若当前结尾已晚于 VAD 尾沿（边界校准已经裁到 `尾沿+120ms`）保持不变，避免重复加 120ms；否则基线延到 `当前结尾+120ms`，VAD 尾沿更晚时延到 `min(VAD尾沿+120ms, 当前结尾+300ms)`，并始终不超过下一条起点前 50ms 或媒体总时长。报告 `work/asr-tail-pad/report.json`、备份 `work/original.asr.pre-tail-pad.srt`，`asrTailPad:false` 可关闭。
10. `job.mjs` 先按需释放 ASR 显存，再预热初翻/复核模型（`num_ctx` 与真实请求一致，避免二次加载），然后调 `pipeline.mjs`：按任务选择的模型分批、JSON Schema、缺条修复/单条回退；空译先重试，仍空则回退源文并打 `source_fallback`；`flagged` 质量抽检按标记、高风险、分层随机采样选条，复核只采纳能减少问题且不新增问题的候选。泰语目标提示词追加简洁表达要求；译文校验对非中文/日文目标的汉字残留打硬标记 `han_residue`。质量默认 ASR 为 `large-v3`。
11. `layout.mjs`：按语言断行、两行平衡，并产出 CPS、最短时长、时长上限等**标记**；不静默丢字，也**不修改任何 `startMs`/`endMs`**（不会计算延长后的结束时间）。太短/太快要靠缩短译文、拆条或手动调整解决。
12. `translation-store.mjs` 写 `translation.json` / `translation.machine.json`；桌面端校准后，`exportJob` 以 `translation.json` 为唯一来源按选择重建产物、配置和 manifest；01 是软字幕（带 `subtitleFile` 供桌面端叠加预览），02 硬/软可选，06 是可选双语硬字幕。
13. `ffmpeg.mjs`：实际试编码后选择 NVENC/QSV/AMF，失败回退 libx264（`veryfast`）；`styles.mjs` 提供横屏/竖屏/电影样式。HEVC 等 Chromium 不可播的输入会额外生成 `work/preview.mp4`（H.264/720p）供校准页预览。
14. `queue.mjs`：串行、JSON 持久化、AbortSignal 取消；新增 `review`（待校准）与 `exporting`（导出）状态，删除任务时连同任务目录一起删除。

## 设计约束

- 同一批绝不混不同目标语言；任务一次只处理一个方向。
- 专用翻译模型不硬套 JSON；HY-MT 走纯文本单条。
- 自动语种识别：视频用 Whisper（识别出的代码可直接进入语言分层解析）；SRT/内嵌文本仍用五种文字脚本；日文纯汉字会判中文，需 `--source ja`。
- 断行是规则算法，不是 LLM；泰语用 `Intl.Segmenter`，CJK 做基本禁则。
- 空译不允许进入成品：批量缺条会重试，单条再重试一次更高温度 + 纯文本回退；仍空则填源文并标记，交给校准页处理。
- 校准稿 `translation.json` 是导出唯一来源；`translation.machine.json` 只用于差异统计，绝不参与导出。
- 硬字幕编码按 `auto|cpu|gpu` 选择；GPU 驱动/FFmpeg 不匹配时自动回退 libx264。
- 队列状态写入 `queue.json`；重启后运行中/导出中任务标记中断，已完成和待校准任务保留。
- 取消使用 AbortSignal + `taskkill /T /F` 杀 ASR/FFmpeg 进程树；翻译中的当前请求会等返回。
- 删除任务记录会先删除 `jobs/<任务ID>`，路径必须位于 jobs 根目录内；删除失败则保留记录。

## 测试

```powershell
# 在 packages\translator-core 下
npm test -- --test-concurrency=1
```

测试覆盖 SRT/时间戳、5 语种识别、标签、布局、FFmpeg 探测/软封装/硬烧录/编码器/abort、队列持久化/取消/待校准/导出/删除目录、样式、翻译校验、模型 profile、校准稿存储与差异、ASR 重叠裁剪、空译重试与回退（本地假 Ollama）、ASR 常驻会话的 ready 超时恢复/取消回收/UTF-8 解码/Qwen 临时目录清理（假 worker）、8 方向复核路由、候选裁决/拒绝/冲突、分层抽样、确定性校验、HY-MT 初翻协议、预设、复核审计持久化、跨文字长度阈值与 flag 比较、语言分层/大小写与地区别名归一/实验性旁路/自动复核跳过与显式复核/默认提示词 golden 快照/导出实验性标记/桌面非五种语言名称回退，以及桌面端三轨时间轴、逐条位置/样式、快捷键、多语言文案、导出选择与任务目录命名。以实际测试命令输出为准。

## 2026-12-18 P0 24 条试点结论摘要

最终 24/24 有效（原 ko→zh 中档候选无语音，按批准替换为 5nxCR08McOo 并补跑成功），见 `docs/benchmarks/20261218-p0-pilot/report.md`。核心发现：复核覆盖 1972/5539 条（35.6%），但 accepted 仅 73 条、needs_human 1335 条（67.7%）；10 条 needs_human AI 抽查中 8 条只是正常同义改写。P1 首先做“语义裁判/冲突降噪”，而不是继续加抽检。泰语 `large-v3` ASR 为 27.1 分钟 / 28.4 分钟视频，是下一项要单独对照的瓶颈；上下文窗口等 P1 项尚未测。

P1 语义裁判（2026-12-18 晚）：对初稿与候选都无校验标记、仅因相似度 <0.6 成为 `needs_human` 的 1314 条冲突，用 Qwen3.5 4B 批量 JSON 裁判回放得到 candidate_ok 1156（88.0%）、candidate_bad 113（8.6%）、uncertain 45（3.4%），335 次调用约 23.2 分钟；若应用则 needs_human 1335→179、review_conflict 1335→179。这个回放没有写回原 `translation.json`，也不是人工金标。实现为 `translateCues` 的 `judgeConflicts`（默认开启，可传 false 关闭）；`review.judge` 与 `prepared.reviewPolicy.judge` 保存审计，`job.mjs` 增加 judge 阶段进度与配置 md 行。最终 Node 测试 93/93。5 条子集真实重跑（4 新 + Vgj 烟雾）：裁判 evaluated 117（ok 101、bad 14、uncertain 2）、0 错误；needs_human 121→24、no_change 51→150；4 条新重跑墙钟 13.70→18.68 分钟（+36.3%）；因随机性不是严格配对 A/B。

高风险原因观测（2026-12-19）：每个 cue 保留 `riskReasons`、`review.riskReasons`，`reviewPolicy.riskReasonCounts` / `riskCombinationCounts` 写入 prepared；配置 md 展示原因分布。回算 24 条：1300 条命中高风险（23.5%），有处理信号 180 条（13.8%，代理口径）：number_or_unit 328→88（26.8%）、entity_or_code 97→15（15.5%）、negation 931→100（10.7%）、glossary 0；negation-only 898 条仅 88 条有信号（9.8%）。

只是观测，覆盖规则未改；详见 report 第 9 节与 `p1-risk-observability.json`。what-if 缩窄回放：negation-only 使送检 −758（−38.4%）但丢掉 72 条裁判后 needs_human（占高风险 needs_human 118 的 61.0%）；entity-only −58（−2.9%）、0 信号损失；按源语言拆：仅中文源 negation-only 送检 −445（−22.6%）、丢 21 条裁判后 needs_human（占高风险 118 的 17.8%）；非中文源 −313、丢 51 条。质量优先下未采用任何缩窄，默认未改；详见 report 第 10 节。

泰语 ASR 对照（2026-12-19）：large-v3 1623.5s / 伪参考 CER 16.2%；medium 905.5s 但短视频只覆盖 79.1%、CER 39.9%，不可用；Qwen3-ASR 1657.7s、CER 17.7%，没有速度/质量优势；继续保留 large-v3 默认。

独立耗时拆分与上下文 A/B（2026-12-19）：`translationBreakdown` 记录初稿/复核/裁判累计与预热；`contextWindow`（chat 默认0，HY plain旧默认2）与 `hyPromptStyle:'official'` 为可选。8条 short 四臂 A/B（Qwen+HY 完整路径，同ASR同seed一次）：baseline needs20、context2 needs14、official needs26、both needs28；context2 略好但不显著，official 更差，均未改默认。独立 Gemma3 双裁判复判258条与 Qwen 的二元一致约64%（分层加权约78%，kappa低），只能把语义裁判视为启发式，不能当金标。测试93/93。完整24条含裁判端到端重跑（2026-12-19）：needs_human 1335→183（−86.3%）、墙钟110.0→141.4分钟（+28.6%）、裁判1284条（1128 ok/113 bad/43 uncertain）、0错误。批量阶段调度经评估不实施。
