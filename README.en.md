<div align="center">

<img src="apps/desktop/build/icon.png" width="112" alt="VoxSub icon" />

# VoxSub

**Local speech recognition · Local AI translation · Subtitle calibration · Video & subtitle export**

[简体中文](README.md) · [English](README.en.md) · [Download latest](https://github.com/Bulutor/VoxSub/releases/latest) · [Subtitle Editor Guide](docs/editor.en.md)

</div>

VoxSub is a Windows desktop subtitle tool for creators: import a video, reuse embedded text subtitles or transcribe speech locally, draft and review the translation, refine it in a cue-by-cue editor, then export only the outputs you need. Video, subtitles and model inference stay on your machine — **your videos are never uploaded**.

- **Local first**: recognition, translation, review and rendering run on your computer, with no telemetry; content leaves your machine only when you manually give an AI chat check package to an external service.
- **Tiered source-language support**: Chinese, Thai, Japanese, Korean and English keep dedicated prompts and quality tuning; other source languages identified by ASR can use an experimental generic translation path.
- **A subtitle editor built for creators**: cue-level editing, live preview, a three-track timeline, resizable panes, independent source/translation styles, per-cue positioning and a complete shortcut reference.
- **Export what you need**: translated hard/soft-subtitle video, original-language subtitled video, bilingual hard-subtitle video, and original/translated/bilingual SRT.

## Contents

- [Download and install](#download-and-install)
- [First run: prepare the runtime](#first-run-prepare-the-runtime)
- [Quick start](#quick-start)
- [Main window and options](#main-window-and-options)
- [Calibrate, edit and export](#calibrate-edit-and-export)
- [AI chat check](#ai-chat-check)
- [Settings, folders and runtime](#settings-folders-and-runtime)
- [Run from source, test and build](#run-from-source-test-and-build)
- [Privacy, limits and optional backend](#privacy-limits-and-optional-backend)

## Download and install

- **Installer (Windows 10/11 x64)**: go to [GitHub Releases](https://github.com/Bulutor/VoxSub/releases/latest) and download the latest `VoxSub-<version>-x64.exe`. Run it and choose an installation folder in the wizard.
- The NSIS installer lets you pick the folder and can create a desktop shortcut. **The installer is not code-signed**, so Windows SmartScreen may show “Unknown publisher”. Check the source and the SHA-256 on the release page before running it.
- Bundled: FFmpeg, portable Python, the Faster-Whisper worker and the subtitle core. **Ollama, translation models and speech-recognition models** are not bundled; the first-run wizard downloads them on demand (next section).

## First run: prepare the runtime

1. Start VoxSub → click the **gear → Settings → Open runtime setup wizard** at top right. Clicking the disconnected Ollama status also opens the wizard.
2. The wizard lists the **actual download URL, destination and recommendation badge** for every missing component. It selects missing recommended items by default: portable Ollama runtime, Qwen3.5 4B, HY-MT1.5 7B and Faster-Whisper large-v3.
3. Review them, tick “I have reviewed the download URLs and destinations above and agree to start downloading”, then click **Start setup**. Keep the window open while downloads run.
4. You can also run this script from the installation folder to open the same wizard:

   ```powershell
   powershell -ExecutionPolicy Bypass -File "<install folder>\resources\scripts\setup-runtime.ps1"
   ```

The wizard sets `OLLAMA_MODELS`, `VOXSUB_ASR_MODEL_DIR`, `VOXSUB_QWEN_ASR_MODEL_DIR`, `HF_HOME` and related variables **inside the VoxSub process only**, and puts `<tools folder>\ollama` in front of the process `PATH`. **No system/user environment variables are changed and no administrator rights are needed.** If the install folder is not writable, Settings says so and tools/models fall back to the application-data folder. ASR weights download from `https://hf-mirror.com` by default and can be redirected with `HF_ENDPOINT`; use the URLs shown in the wizard as the source of truth.

![Runtime setup wizard](docs/readme/06-setup-zh.png)

**Figure 6 — Runtime setup wizard.** ① current status and number selected; ② portable Ollama runtime; ③ translation models with URL, destination and ready state.

![Confirm downloads and start setup](docs/readme/07-setup-confirm-zh.png)

**Figure 7 — Lower part of the wizard.** ④ speech models, with `large-v3` selected by default; ⑤ environment variables scoped to VoxSub and its child processes; ⑥ review checkbox and **Start setup**.

## Quick start

1. **Import a video**: drag it in or click **Choose file**. Supported formats: `MP4 / MKV / MOV / AVI / WebM / M4V / TS`.
2. **Choose options**: source/target language, a duration preset and the models you want. For a quick first run, apply a duration preset.
3. **Start the job**: jobs run one at a time. A usable text subtitle track is extracted; otherwise the selected ASR runs. When recognition, draft and review finish, the job is **Ready to calibrate**.
4. **Calibrate subtitles**: click **Calibrate subtitles** to edit cues, preview the result and adjust styles or timing. **Generate directly** skips manual editing.
5. **Generate files**: click **Generate files** in the editor and tick the outputs you need (by default only the translated video; config and manifest are always generated). Click **Open folder** on the task card when done.

> **Deleting a job deletes its whole task folder**, including `work/`, `export/`, drafts, generated videos/SRTs and any files you put there yourself. This cannot be undone; the original imported video lives outside the task folder. To stop a running job, use **Cancel**, not **Delete**.

![Main window (top)](docs/readme/01-main-top-zh.png)

**Figure 1 — Main window (earlier UI screenshot).** ① Ollama status, output folder, UI language (简体中文 / English / ไทย) and Settings; ② duration presets; ③ source/target language; ④ draft/review/speech models; ⑤ performance & preheat; ⑥ glossary; ⑦ review mode/subtitle mode; ⑧ job queue. The current version also has a **Shortcuts** button beside the guide link.

![Main window (bottom)](docs/readme/02-main-options-zh.png)

**Figure 2 — Lower main-window options (earlier UI screenshot).** ⑨ encoder/subtitle style; ⑩ ASR device; ⑪ ASR gap fill; ⑫ Start job. The old “Extra bilingual subtitles” checkbox has moved into the editor's **Generate files** dialog.

## Main window and options

| Control | What it does / recommendation |
|---|---|
| Duration presets | Under 1 min / 1–5 / 5–10 / 10–30 / 30+ minutes. Every preset applies the same quality-first setup: Qwen3.5 4B draft, quality-spot-check review with the automatic reviewer, the best downloaded ASR, hard subtitles, auto encoder, landscape style and auto ASR device. You can still change each option afterwards. |
| Source / target language | In the desktop app, source can be Auto / Chinese / Thai / Japanese / Korean / English; targets are those five. Auto source runs a 30-second audio preflight (blocking early only when confidence ≥0.8) and is checked again against the actual subtitle/ASR result. See [Experimental source languages](#experimental-source-languages) for verified versus experimental handling. |
| Draft model | **Qwen3.5 4B** by default. The model button lists installed Ollama models with tag, size and notes, and lets you switch. |
| Review model | **Auto** by default: resolves **HY-MT1.5 7B** only for directions between the five verified languages; pick another installed model or turn review off. |
| Speech model | **large-v3** by default; small (fast) and medium (balanced) are also available. Only **text subtitle tracks** (such as SRT/ASS/WebVTT/mov_text) are reused; bitmap subtitles such as PGS fall back to ASR. VoxSub picks one usable text track automatically and has no track picker. Qwen3-ASR 1.7B is an optional extra backend; see [Optional backend](#privacy-limits-and-optional-backend). |
| Review mode | **Quality spot check (recommended)**: every flagged or high-risk cue is reviewed plus a reproducible ~15% time-stratified random sample; **All candidates** is slower; **Off** is fastest. |
| Subtitle mode | **Hard**: burn the translation into the picture (`02_translated_hardsub.mp4`); **Soft**: mux a switchable subtitle track (`02_translated_softsub.mkv`). |
| Encoder | **Auto / GPU**: try hardware encoding first and fall back to libx264 on failure; **CPU**: force software encoding. |
| Subtitle style | Landscape / vertical / movie presets with starting fonts, sizes and margins matched to the target language. Refine source and translation slots separately in the editor. |
| ASR device | Auto (recommended) / CPU / CUDA. Release ASR VRAM from “Performance & preheat” when memory is tight. |
| ASR word timestamps | On by default for ASR jobs: faster-whisper runs with `word_timestamps` and each cue starts at its first word and ends at its last word. Thai and other unspaced text uses Whisper's subword timings without splitting on spaces; Qwen text reuses the same segment's Whisper word timings. Raw word data is in `work/asr-words/words.json`. |
| ASR gap fill | On by default for Faster-Whisper jobs: VAD finds speech not covered by subtitles (missing gaps ≥2 seconds) and re-transcribes only those regions. Better coverage, slightly slower. |
| ASR boundary trim | On by default for ASR jobs: fine-grained VAD locates each utterance's real start/end and removes only silent overhang at cue edges, keeping a small lead-in and hold. It never extends, merges, splits or rewrites cues; see the note below for details and limits. |
| ASR blind-spot rescue | On by default for ASR jobs: long spans with no subtitle (≥5 s) are re-transcribed in overlapping windows with VAD disabled, recovering dialogue masked by music that VAD missed. Low-confidence, wrong-language or suspected-song candidates are rejected. |
| ASR word-gap rewind | On by default for ASR jobs: cues with an internal word-timing gap ≥800 ms are re-aligned from a short VAD-off window around their trailing words; timing changes only when the recovered text has ≥0.75 similarity with the whole cue text. |
| ASR tail hold | On by default for ASR jobs: after the short-cue merge and before translation, every final source cue gets a readable tail: at least last word end +120 ms, following the fine VAD tail up to 300 ms beyond the word end, always stopped at least 50 ms before the next cue; a boundary-trimmed cue that already ends past the VAD tail is left unchanged (no double hold). |
| ASR short-cue merge | On by default before translation for ASR cues: a cue shorter than 800 ms is joined to the next cue when the pause is ≤800 ms, the combined duration is ≤3500 ms and the language character budget fits. |
| Glossary | One `source term=translation` per line (`=>` also works). Terms enter draft and review prompts and AI chat check packages generated afterwards. |
| Performance & preheat | Shows whether draft/review/speech models are loaded; warm the current task, load ASR, release ASR VRAM or refresh status. Ollama keep-alive defaults to 2 h, with 4 h, 8 h or forever available. |

> **ASR word timestamps** are on by default for faster-whisper, both in the persistent daemon and in the one-shot worker. The `medium` Whisper timeline used by the Qwen3-ASR backend also enables them; Qwen only replaces the text. Node saves each segment's `words` to `work/asr-words/words.json` and checks/resets every cue's `startMs`/`endMs` to its first word's start and last word's end. Per-change timestamps are in `work/asr-words/report.json`; if Node actually changes a time it backs up `work/original.asr.pre-word.srt`. Once word timestamps are on, faster-whisper's worker usually already emits segment bounds at the first/last word — including the Qwen axis with `vad_filter=False` — so Node records them as aligned with `adjusted:0` and changes nothing. Word timings are a DTW approximation, not forced alignment; Thai/Chinese subword times come directly from Whisper's `words` list, never from splitting on spaces.
>
> **ASR boundary trim** runs after ASR transcription, word timing and Faster-Whisper gap fill, and before translation; jobs that reuse embedded subtitles are not changed. Subtitles still appear about 80 ms before speech and stay about 120 ms after it ends. Overhang under 150 ms, or trimming that would leave a cue shorter than 300 ms, is ignored; overlapping cues or ambiguous speech ownership are left alone. Per-change timestamps and milliseconds are in `work/asr-boundaries/report.json`, the pre-trim timestamps are backed up as `work/original.asr.pre-boundary.srt`, and `export/00_翻译配置.md` plus `asr.boundary` in `manifest.json` carry the summary. Limit: VAD cannot tell music or laughter from speech, nor split one continuous utterance across several cues, so this pass removes silent edges behind early starts and lingering ends only; it does not fix wrong or missing words. Pass `asrBoundaryCalibration: false` in job options to disable it.
>
> **Layout never extends a cue for readability.** `layoutCues` only wraps lines and adds quality flags (`min_duration`, `cps_high`, `too_long`, `line_overflow`); it never changes `startMs`/`endMs` to satisfy minimum duration or CPS. A cue is not stretched into a two-second pause before the next line. Short or fast translations are flagged for shortening, splitting or manual adjustment instead. Pass `asrWordTimestamps: false` in job options to disable word-timestamp application and keep segment timing.
>
> **Music-resistant rescue and word-gap repair**: `asr-gap-rescue.mjs` re-transcribes uncovered spans ≥5 s in 12 s windows with a 10 s stride and `vadFilter:false`. A candidate is written only when `no_speech_prob ≤ 0.5`, `avg_logprob ≥ -1.0`, it is not excessively repetitive and its script fits the source language (Chinese candidates cannot mix in kana or large runs of Latin text); fragments within 250 ms are joined. The VAD gap fill applies the same confidence/script gates, rejected candidates are not added, and coverage warnings label unconfirmed activity as suspected music/noise rather than definite missing dialogue. `asr-word-gap-repair.mjs` takes cues whose word timings have an internal gap ≥800 ms, re-transcribes a VAD-off window from 800 ms before to 600 ms after the trailing word group, then only enters timing write-back when text similarity to the whole cue is ≥0.75, and the new start is constrained by fine-grained VAD: max(recovered first-word start, earliest VAD speech start in the window - 80 ms). A window with no VAD speech skips the repair with no_vad_speech and keeps the pre-repair timing; e.g. "你敢打老人" starts at 43.826 s instead of 42.90 s, no ~1 s lead. Reports: `work/asr-gap-rescue/report.json`, `work/asr-word-gap-repair/report.json`; backups: `work/original.asr.pre-gap-rescue.srt`, `work/original.asr.pre-word-repair.srt`. Disable with job options `asrGapRescue:false` / `asrWordGapRepair:false`.
>
> **ASR tail hold**: after `mergeShortCues` and before translation, `asr-tail-pad.mjs` adds the hold to every final source cue. If the cue already ends after the VAD tail (for example boundary trim already produced VAD tail +120 ms), it is left unchanged to avoid a second hold. Otherwise the baseline extends to current end +120 ms; if the VAD tail is later it follows to min(VAD tail +120 ms, current end +300 ms), always capped by next cue start -50 ms and the media duration. Normal, merged, rescued and word-gap-repaired cues all get this pass. Report: `work/asr-tail-pad/report.json`; backup `work/original.asr.pre-tail-pad.srt`; disable with `asrTailPad:false`.
>
> **Short-cue merge and translation QA**: before translation, `mergeShortCues` joins eligible short cues (for example "那你亲我一下" + "当做我的青春损失费", or "所幸" + "过程足够美好") so they are not two flashing lines; details are in `work/asr-short-merge/report.json`, disable with `asrShortCueMerge:false`. Thai-target prompts (batch plus HY/generic plain protocols) ask for concise natural Thai without dropping meaning, names, numbers, negation or tone. Translation validation adds a hard `han_residue` flag when a non-Chinese/Japanese target still contains Han characters (for example Thai text carrying "明明"), so it enters review/manual calibration; `cps_high` and `min_duration` remain readability hints only.

### Experimental source languages

The **verified languages** are Chinese, Thai, Japanese, Korean and English. They keep their tuned prompts, automatic review routing and validation; golden tests lock the default prompts for five representative language pairs, and the experimental bypass does not change them.

**Experimental bypass**: when Source is Auto, the job has no usable embedded text subtitle, and ASR identifies a language outside those five (for example Spanish `es`, French `fr` or Portuguese `pt`), the job no longer fails before translation. It takes the generic translation path instead:

- It uses generic prompts with the actual language name. **Translation quality is not verified or guaranteed**, and targets remain limited to the five verified languages. Source support covers the 100 language codes bundled Faster-Whisper 1.2.1 can return (including the five verified languages); unrecognized codes or codes outside that set are still rejected.
- After preparation, the job card shows an **Experimental** badge and task warnings, and the editor header shows the normalized source-language name. `00_翻译配置.md` and `manifest.json` record `experimental` and the resolved `sourceLang`.
- With review model **Auto**, an unverified language pair does not guess a default model: automatic review is skipped with a warning, even when Review mode is not Off. If you explicitly choose a concrete review model and Review mode is not Off, review still runs as selected.
- Language tags are normalized before subtitle-track matching, ASR and translation: case, region/script variants and common legacy codes map to a base ASR code (`EN` / `en-US` → `en`, `zh-Hans` → `zh`, `pt-BR` → `pt`, `spa` → `es`). Valid variants of the five verified languages stay on the original tuned path and keep automatic review.
- **The desktop entry point is Auto + ASR only**: the source dropdown offers no language outside the five and there is no “force ASR” switch. An **embedded text subtitle** is preferred when present, and its automatic detection uses writing scripts for the five verified languages only. Other text can be misclassified as one of them (Latin-script Spanish is treated as English) and does not enter the experimental bypass. For such files, specify the source explicitly with the core CLI's `--source <code>` (`job-cli` supports it too; make sure the right subtitle track is chosen), or import a copy with the embedded text track removed so ASR identifies the language.

![Experimental source-language job](docs/readme/13-experimental-language-zh.png)

**Figure 13 — Experimental source-language job (test-data illustration).** After ASR identifies Spanish, the job card shows “Spanish → Chinese”, an “Experimental” badge, and warnings about the generic prompt path and skipped automatic review. Screenshots show the Simplified Chinese UI.

**How does review change the draft?** A review candidate replaces the draft only when it passes validation, **removes existing flags and adds no flags**. Other differences keep the draft and, when the rewrite is substantially different, mark it for human review. For unflagged but substantially rewritten candidates, enabled review also runs a semantic judge with the current batch-JSON draft model by default: `candidate_ok` clears only the conflict flag without rewriting the translation, while `candidate_bad` / `uncertain` keep the human-review flag. Review therefore adds one or more inference passes; an 8 GB GPU usually cannot keep Qwen3.5 4B and HY-MT1.5 7B resident together, so the job swaps models in stages.

![Model picker](docs/readme/08-models-zh.png)

**Figure 8 — Model picker.** ① Draft / Review / Speech tabs; ② model cards with recommended/current badges, tag, size and notes — click a card to switch; ③ actual model-store folder and **Open folder**.

## Calibrate, edit and export

When a job is **Ready to calibrate**, click **Calibrate subtitles**. Edits save automatically. Clicking **Generate files** rebuilds every video and SRT from the calibrated `work/translation.json`; pending edits are saved first. For full timeline, shortcut, style and per-cue position details, see the **[Subtitle Editor Guide](docs/editor.en.md)**.

![Subtitle editor](docs/readme/03-editor-zh.png)

**Figure 3 — Subtitle editor (earlier UI screenshot).** ① top actions: Back, Unify glossary, AI chat check, Generate files; ② filters and cue editing; ③ original video preview with live subtitle styling; ④ subtitle timeline; ⑤ **Style / Position** inspector; ⑥ dividers resize the panes.

- **Editing and filters**: edit source text, translation, start/end timecodes; filter by **All / Needs work / Empty / Edited**; split, merge, insert or delete. Merge applies only to the next cue on the same track; splitting keeps the original track.
- **Preview and playback**: `Space` play/pause, `← / →` rewind/forward by the control-bar step (1s / 5s / 10s, default 5s). Seven speed choices from 0.5X to 2X are remembered for the current editing session only. Text fields, sliders, dialogs and similar controls keep their native keyboard behaviour.
- **Source / translation styles**: switch between two slots in the inspector and set font, size, bold/italic/underline, colour, letter spacing and eight presets independently. With “Show source above translation” on, the source subtitle sits about 11% of the frame height above the translation by default; turning it off removes it from the preview and hard-subtitle video while preserving its saved style.
- **Per-cue positions**: each cue stores separate X/Y for source and translation. On the **Position** tab, drag the subtitle, nudge with arrows (`Shift` = 5%), snap to the 3×3 guide, bottom-center, reset or type percentages. **Apply to all cues** copies only the active slot's X/Y and also makes it the default for new cues; typography stays global. Position and layer affect the preview and hard-subtitle videos (including bilingual), not the original-language track, SRTs or soft subtitles.
- **Three-track timeline**: drag a bar or either edge to change its times; gaps are allowed and the minimum is 100 ms. Same-track overlap is forbidden while different tracks may overlap. Right-click **Raise / Lower** moves a cue among three tracks; empty tracks are hidden and higher tracks render above lower ones in previews and hard subtitles. Drag the dividers to resize panes and the timeline (192–520 px); arrow keys nudge and double-click resets. Layout persists across restarts.
- **Playhead and shortcuts**: `J` or double-click the handle pins/unpins the line, `K` centers once, `G` toggles center-follow; `Ctrl` / `Shift` / `Alt` combinations move timeline cues, change an edge or align to the playhead. See the [editor guide](docs/editor.en.md#shortcuts-and-playhead) or the in-app **Shortcuts** dialog for every binding.

![Three track pairs and resizable timeline](docs/readme/09-editor-resizable-zh.png)

**Figure 9 — Three explicit track pairs (test-fixture demonstration).** Raising the timeline to 520 px shows all three source/translation pairs together with the thumbnail strip; empty tracks are hidden.

![Shortcut dialog](docs/readme/10-shortcuts-zh.png)

**Figure 10 — Shortcut dialog.** Open it from the main header or beside Back in the editor; three groups (Playback, Timeline, Position) cover 16 key/mouse actions.

- **Unify glossary**: scan subtitles against the glossary, preview “old translation → unified translation”, and write back only after confirming. Entries that cannot be rewritten automatically appear as “Needs unification”. Applying unified translations or saving the glossary marks an existing AI chat check package stale; regenerate it before importing again so it includes the new translations/terms.

### Generate files

Clicking **Generate files** in the editor opens a multi-select dialog. `00_翻译配置.md` and `manifest.json` are fixed-checked and always generated; at least one other product must be selected. **Only the translated video is checked by default**; **Generate directly** on a task card skips the dialog and uses that same default. Only selected outputs are written: old VoxSub-generated products that are no longer selected are removed, while other files in the folder are kept.

| File | Content |
|---|---|
| `00_翻译配置.md` | Always generated: models, review policy, options, timings and calibration statistics |
| `manifest.json` | Always generated: artifact list, options, input/output paths and calibration metadata |
| `01_original_with_subs.*` | Selectable, unchecked by default: original-language video with soft subtitles |
| `02_translated_hardsub.mp4` / `02_translated_softsub.mkv` | Selectable, checked by default: the translated video in the job's chosen hard/soft subtitle mode |
| `06_bilingual_hardsub.mp4` | Selectable, unchecked by default: bilingual hard-subtitle video that keeps the original audio and **always** burns both source and translation with both slots' styles and per-cue positions, regardless of the “Show source above translation” toggle |
| `04_translated.srt` | Selectable, unchecked by default: translated SRT |
| `03_original.srt` | Selectable, unchecked by default: original-language SRT generated from the calibrated source column |
| `05_bilingual.srt` | Selectable, unchecked by default: source + translation bilingual SRT regenerated from every calibrated cue, including added, edited and overlapping cues |

![Generate files dialog](docs/readme/11-export-dialog-zh.png)

**Figure 11 — Generate files dialog.** Metadata is fixed-checked; the example uses the default selection, generating only the translated hard-subtitle video.

- **Task-folder naming**: each new task folder under the output root is named `YYYYMMDD-HHMMSS-original-filename-without-extension`; for example `demo.mp4` created at 2026-12-22 13:50:12 gives `20261222-135012-demo`. Only characters Windows forbids are replaced, trailing dots/spaces are removed, same-second duplicates get `-2`, `-3`, and the title is capped at 80 characters. Existing tasks keep their old folder names and paths; nothing is renamed or moved automatically.
- **Export protection**: every export first builds all selected products in a sibling staging folder and then swaps the whole folder into that task's `export`, so a half-finished export is never published. If the old `export` cannot be replaced (for example, a player holds a file open), the old export is kept and the error reports where the complete staged result is stored.

## AI chat check

This optional **manual review** workflow never connects to or automatically uploads to an external AI chat. VoxSub prepares the package and validates/applies the revision you bring back.

![AI chat check](docs/readme/04-ai-chat-zh.png)

**Figure 4 — AI chat check.** ① prepare the package and copy the prompt; ② import or paste the bilingual SRT returned by AI chat, inspect the diff and apply.

1. **Prepare the package**: in the editor click **AI chat check → Generate bilingual SRT + check TXT**. Files are written only to the task's `work/ai-chat-review/`; `export/` is not written or cleared. The `export` directory may already exist from job preparation, but products are produced only by export.
2. **Hand it to AI chat manually**: click **Copy prompt for AI chat**, open your preferred AI chat, upload `ai-chat-review.txt` and paste the prompt. Ask it to return a complete bilingual SRT. The prompt includes the current glossary; cue count, order, timecodes and source text must stay unchanged.
3. **Bring the revision back**: click **Import revised SRT file** or paste the returned SRT. VoxSub validates cue count, order, timecodes and source text, allowing only translations to change. Any error blocks the import and lists every problem while leaving subtitles untouched; copy the red correction prompt to fix them in one pass. After validation, tick individual changes in the diff and click **Apply**.
4. **Stale checks**: after editing subtitles, applying unified translations or saving the glossary, an existing check package is stale and must be regenerated before another import. Final videos and SRTs are always rendered by VoxSub from the calibrated draft, never copied straight from the AI-returned SRT.

## Settings, folders and runtime

Click the **gear** at top right.

![Settings (earlier UI screenshot)](docs/readme/05-settings-zh.png)

**Figure 5 — Settings (earlier UI screenshot; the footer shows an old version number).** ① output location: default/custom badge, current path, Change folder, Restore default, Open folder; ② effective tool/model folders and the runtime-setup button.

- **Change folder** saves immediately. New jobs and exports go to the new folder; **existing jobs keep their original paths** and remain viewable, editable and exportable. Missing folders are created; a path that is not a folder or is not writable is rejected with a message.
- Default output folder: `<install folder>\output` for packaged builds; `<project>\.voxsub-data\output` for development. The current path is always shown in the top bar and Settings.
- Tools and models normally live in `<install folder>\tools` and `<install folder>\models`. If the process already defines a variable of the same name (for example, your own `OLLAMA_MODELS`), VoxSub keeps using it; Settings and the wizard display the effective paths. If the install folder is not writable, VoxSub falls back to the application-data folder and says so.

```text
<install folder>\
├─ VoxSub.exe
├─ tools\ollama\                     portable Ollama runtime
├─ models\
│  ├─ ollama\                        OLLAMA_MODELS (translation models)
│  ├─ faster-whisper\                VOXSUB_ASR_MODEL_DIR
│  ├─ qwen3-asr-1.7b\                VOXSUB_QWEN_ASR_MODEL_DIR (optional)
│  └─ hf-cache\                      HF_HOME
├─ output\                           default output folder (change in Settings)
└─ resources\
   ├─ ffmpeg\  python\  translator-core\
   └─ scripts\setup-runtime.ps1
```

## Run from source, test and build

Requires Windows, **Node.js 22.12+** (some build dependencies in the lockfile require `>=22.12.0`) and npm. Development also needs FFmpeg and an ASR Python environment; installer users do not.

```powershell
git clone https://github.com/Bulutor/VoxSub.git
cd VoxSub\apps\desktop
npm install
npm run build
npm start          # launch Electron with the production bundle
# or npm run dev   # Vite + Electron development mode
```

- **FFmpeg**: put `ffmpeg.exe` and `ffprobe.exe` on `PATH`, or set `FFMPEG_PATH` and `FFPROBE_PATH`. Desktop thumbnails also look in `apps\desktop\resources\ffmpeg\`.
- **Faster-Whisper**: follow the [ASR worker notes](python/asr-worker/README.md) to create `.venv-asr` and install its requirements; alternatively set `VOXSUB_ASR_PYTHON` and `VOXSUB_ASR_WORKER` to an existing environment/entry point. The in-app wizard downloads weights but does not install Python packages.

```powershell
# Continuing from apps\desktop: go back to the repository root for core tests
cd ..\..
npm test --prefix packages/translator-core -- --test-concurrency=1

# Return to the desktop package and build the NSIS installer
cd apps\desktop
npm run dist:nsis
# Output: apps\desktop\release\VoxSub-<version>-x64.exe (version comes from package.json)
```

Packaging adds `apps\desktop\resources\{ffmpeg,python}`, the translation core and the runtime helper to the installer. `resources\ffmpeg` and portable Python (including the synced `asr-worker` and `qwen-asr-worker` scripts) are **local, untracked build resources** that must be prepared in advance; the repository scripts do not build the portable Python environment from scratch. `npm run build` only builds the renderer; `npm run dist:dir` only creates the unpacked directory.

Developer notes: [desktop development guide](apps/desktop/README.md); translation/review pipeline: [translator core](packages/translator-core/README.md); editor usage: [Subtitle Editor Guide](docs/editor.en.md).

## Privacy, limits and optional backend

- **Local processing**: video, subtitles and model inference stay on your computer. VoxSub has no telemetry and never uploads content automatically; data leaves your machine only when you manually give an AI chat check package to an external AI chat.
- **Consent before download**: the wizard shows every component's URL and destination before downloading and starts only after you tick confirmation. First downloads are large (the portable Ollama runtime is about 1.8 GB, models range from several GB to over ten GB; see the release page and wizard for current sizes), so plan disk space and keep a network connection available.
- **VRAM**: an 8 GB GPU usually cannot hold Qwen3.5 4B and HY-MT1.5 7B together. Jobs load them in stages, and review/semantic judgment may load the draft model again. Use “Performance & preheat” to warm, refresh or release ASR VRAM.
- **Hard subtitles are slower**: they require re-encoding the entire video; soft subtitles only mux a subtitle track. Auto/GPU encoding may fall back to libx264, so encoding can end up on the CPU.
- **Platform and signing**: only a Windows x64 installer is provided for now, and it is not code-signed.
- **Language boundaries**: embedded text subtitles are auto-detected from writing scripts (five verified languages only; kanji-only Japanese can be taken for Chinese, while Latin-script Spanish can be taken for English), and bitmap subtitles fall back to ASR. There is no subtitle-track picker. See [Experimental source languages](#experimental-source-languages) for entry points, review behaviour and the unverified-quality limits of other source languages.

### Optional: Qwen3-ASR 1.7B

The default wizard and installer provide the ready-to-use Faster-Whisper backend. Qwen3-ASR 1.7B weights can be downloaded from the model picker, but **both downloading and running require a separately prepared Qwen Python environment and dependencies first** (it is not bundled, and download reports that the runtime is missing when it is absent). Install `qwen_asr`, PyTorch, `faster-whisper` and the worker's other dependencies separately:

- Development looks for `.venv-qwen-asr\Scripts\python.exe` and `python\qwen-asr-worker\transcribe_qwen.py`; override them with `VOXSUB_QWEN_ASR_PYTHON` and `VOXSUB_QWEN_ASR_WORKER`. The packaged app expects `resources\qwen-asr\python.exe`, with the same environment overrides.
- Qwen produces the text while faster-whisper `medium` supplies timing with word timestamps enabled (first/last word per segment), so that model is also required. This backend does not run the UI automatic-language preflight or ASR gap fill, and is not part of the resident “Load ASR / Release ASR VRAM” preload controls. Faster-Whisper is sufficient for normal use.

Questions, feature ideas or bugs? Open a [GitHub Issue](https://github.com/Bulutor/VoxSub/issues) with the version, Windows version and shareable reproduction details.
