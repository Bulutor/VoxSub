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
- **PyAV 19 兼容 shim**：`faster-whisper 1.2.1` 仍向 `av.open` 传 `metadata_errors`，PyAV 19 已移除；脚本运行时丢掉该参数，不改变解码结果。
- **不依赖系统 FFmpeg**：PyAV 自带解码；任务层仍用 FFmpeg 做封装/烧录。
- **语言 ID**：`--language auto` 用 Whisper 的 `info.language`；纯文本 SRT 由 Node 侧脚本识别。
- 首次下载模型约 500MB（small）；`medium`/`large-v3` 更大。
- 模型缓存与 HF 缓存写入 `VOXSUB_ASR_MODEL_DIR`、`HF_HOME` 指定的目录；请预留足够的磁盘空间。
