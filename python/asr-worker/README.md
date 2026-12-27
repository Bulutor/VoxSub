# VoxSub ASR worker

`faster-whisper` 边车脚本：媒体文件 → 源语言识别 → SRT/JSON。

## 安装

```powershell
# 在仓库根目录执行
py -3.12 -m venv .venv-asr
.\.venv-asr\Scripts\python.exe -m pip install --index-url https://pypi.tuna.tsinghua.edu.cn/simple -r python\asr-worker\requirements.txt
```

模型默认从 `hf-mirror.com` 下载到 `models\faster-whisper`。

## 运行

```powershell
$env:HF_ENDPOINT='https://hf-mirror.com'
$env:HF_HOME='.hf-cache'
$env:HF_HUB_DISABLE_XET='1'

.\.venv-asr\Scripts\python.exe python\asr-worker\transcribe.py `
  --input video.mp4 `
  --output out.srt `
  --model small `
  --device cpu `
  --compute-type int8 `
  --language auto
```

输出最后一行是 JSON 摘要：`language`、`language_probability`、`duration`、`segments` 写文件。

## 说明

- **CPU 默认**：`small` + `int8`，8GB 内存可用；GPU 需 CUDA 12 + cuDNN 9，`--device cuda --compute-type float16`。
- **词级时间戳默认开启**：一次性 worker 与常驻 daemon 都传 `word_timestamps=True`，并在 JSON 摘要 / 结果中返回每段的 `words`（秒）；`--no-word-timestamps` 只用于调试或兼容旧行为。开启 VAD 时 faster-whisper 会把段起止收紧到首末词，Node 侧再保存词级数据并按首末词定界。
- **恢复候选置信度**：`build_row()` 还返回 `avg_logprob`、`no_speech_prob`、`compression_ratio`，用于漏段补偿/盲区补扫拒绝低置信度或疑似音乐候选。
- **VAD 扫描参数**：`--vad-scan` 支持 `--vad-min-silence-ms`（默认 500）、`--vad-speech-pad-ms`（默认 400）、`--vad-threshold`（默认 0.5）；边界校准传 `120 / 30 / 0.35`，漏段补偿沿用默认。
- **PyAV 19 兼容 shim**：`faster-whisper 1.2.1` 仍向 `av.open` 传 `metadata_errors`，PyAV 19 已移除；脚本运行时丢掉该参数，不改变解码结果。
- **不依赖系统 FFmpeg**：PyAV 自带解码；任务层仍用 FFmpeg 做封装/烧录。
- **语言 ID**：`--language auto` 用 Whisper 的 `info.language`；纯文本 SRT 由 Node 侧脚本识别。
- 首次下载模型约 500MB（small）；`medium`/`large-v3` 更大。
- 模型缓存与 HF 缓存写入 `VOXSUB_ASR_MODEL_DIR`、`HF_HOME` 指定的目录；请预留足够的磁盘空间。
