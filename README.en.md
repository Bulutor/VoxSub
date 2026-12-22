<div align="center">

<img src="apps/desktop/build/icon.png" width="112" alt="VoxSub icon" />

# VoxSub

**Local speech recognition · Local AI translation · Subtitle calibration · Video & subtitle export**

[简体中文](README.md) · [English](README.en.md)

</div>

VoxSub is a Windows desktop subtitle tool: import a video, let it run speech recognition, translation and review, refine the subtitles in a side-by-side editor, then multi-select the outputs you want in “Generate files”: an original-language subtitled video, the translated hard/soft-subtitle video, a bilingual video, the original SRT, the translated SRT and the bilingual SRT. Video, subtitles and model inference all stay on your machine — **your videos are never uploaded**.

## Download & install

- **Installer (Windows 10/11 x64)**: [download the latest VoxSub](https://github.com/Bulutor/VoxSub/releases/latest) → `VoxSub-0.3.0-x64.exe`. Run it and choose your installation folder in the wizard.
- The NSIS installer lets you pick the folder; the new logo is used for the installer, shortcuts and the application window.
- The installer is not code-signed yet, so Windows SmartScreen may show “Unknown publisher”. Check the download source and choose “Run anyway”.
- Bundled: FFmpeg, a portable Python runtime, the faster-whisper worker and the translation core. **Ollama, translation models and speech models** are downloaded on demand into the install folder by the in-app wizard (next section).

## First run: prepare the runtime

1. Start VoxSub → click the **gear** at top right → **Settings** → **Open runtime setup wizard**. Clicking the disconnected Ollama status at the top also opens it.
2. The wizard lists the **download URL**, **destination** and recommendation badge for every missing component. Missing recommended items are selected by default (portable Ollama runtime, Qwen3.5 4B, HY-MT1.5 7B, Faster-Whisper large-v3).
3. After reviewing, tick “I have reviewed the download URLs and destinations above and agree to start downloading” → click **Start setup**. Keep the window open while downloads run.
4. Prefer a script? This opens the same wizard directly:

   ```powershell
   powershell -ExecutionPolicy Bypass -File "<install folder>\resources\scripts\setup-runtime.ps1"
   ```

The wizard only configures environment variables **inside the VoxSub process**: `OLLAMA_MODELS`, `VOXSUB_ASR_MODEL_DIR`, `VOXSUB_QWEN_ASR_MODEL_DIR`, `HF_HOME`, and puts `<tools folder>\ollama` in front of `PATH`. **No system environment variables are changed and no administrator rights are needed.** If the install folder is not writable, Settings says so and falls back to the application-data folder for tools and models.

![Runtime setup wizard](docs/readme/06-setup-zh.png)

**Figure 6 — Runtime setup wizard.** ① current status and selected count; ② portable Ollama runtime (URL, destination, status); ③ translation models, each with its URL, destination and ready state.

![Confirm downloads and start setup](docs/readme/07-setup-confirm-zh.png)

**Figure 7 — Lower part of the wizard.** ④ speech models: missing ones are selectable, `large-v3` is the default; ⑤ app-scoped environment variables (apply automatically, only to VoxSub and its child processes); ⑥ confirmation checkbox → **Start setup**.

## Quick start

1. **Import a video**: drag and drop, or click “Choose file”. MP4 / MKV / MOV / AVI / WebM are supported.
2. **Choose options**: source/target language, a duration preset or individual models. For a quick first run, pick a duration preset.
3. **Start job**: jobs run one at a time; after speech recognition and translation the job enters **Ready to calibrate**.
4. **Calibrate subtitles**: click “Calibrate subtitles” to open the editor. Edit translations/timings, and optionally use “Unify glossary” or “AI chat check”. “Generate directly” skips manual editing.
5. **Generate files**: click “Generate files” and tick the outputs you want in the multi-select dialog (by default only the translated video is checked; config and manifest are always generated). Then click “Open folder” on the job card.

![Main window (top)](docs/readme/01-main-top-zh.png)

**Figure 1 — Main window.** ① Ollama status, current output folder, UI language (简体中文/English/ไทย) and Settings; ② duration presets; ③ source / target language; ④ draft / review / speech-recognition model buttons; ⑤ performance & preheat; ⑥ glossary; ⑦ review mode / subtitle mode; ⑧ job queue — “Calibrate subtitles” / “Generate directly” for jobs ready to calibrate, and artifacts / “Calibrate again” for finished jobs.

![Main window (bottom)](docs/readme/02-main-options-zh.png)

**Figure 2 — Lower main-window options.** ⑨ encoder / subtitle style; ⑩ ASR device; ⑪ ASR gap fill; ⑫ Start job. (The old “Extra bilingual subtitles” checkbox in this screenshot has moved into the editor's multi-select Generate dialog.)

## Options reference

| Control | What it does / recommendation |
|---|---|
| Duration preset (Fig. 1 ②) | Under 1 min / 1–5 / 5–10 / 10–30 / 30+ minutes. Applies a quality-first preset (Qwen3.5 4B draft, quality-spot-check review with the automatic review model, best downloaded ASR, hard subtitles, automatic encoder, landscape style, automatic ASR device). Quality is never downgraded for short videos; you can still change every option afterwards. |
| Source / target language (Fig. 1 ③) | Auto / Chinese / Thai / Japanese / Korean / English. With “Auto”, the first 30 seconds are language-checked before starting; if the detected language equals the target, the job is blocked. |
| Draft model (Fig. 1 ④) | Default **Qwen3.5 4B**. Click the model button to switch among installed Ollama models and see tag, size, notes and model folder. |
| Review model (Fig. 1 ④) | Default **Auto**: once the source language is known, **HY-MT1.5 7B** is used for every supported language pair. You can pick another installed model explicitly. |
| Speech model (Fig. 1 ④) | Default **large-v3**; small (fast) and medium are also available. Only needed when the video has no subtitle track. Qwen3-ASR 1.7B is an optional extra backend that needs a separate Python environment and is not installed by the default wizard. |
| Review mode (Fig. 1 ⑦) | **Quality spot check (recommended)**: every flagged or high-risk cue is reviewed plus a ~15% stratified random sample; **All candidates**: review everything (slower); **Off**: fastest. A review candidate replaces the draft only when it passes validation and adds no new flags. |
| Subtitle mode (Fig. 1 ⑦) | **Hard**: burn translated subtitles into the picture (`02_translated_hardsub.mp4`); **Soft**: mux a subtitle track into `02_translated_softsub.mkv` that players can switch off. |
| Encoder (Fig. 2 ⑨) | **Auto** (GPU first) / CPU / GPU. Auto tries GPU, then falls back to libx264. |
| Subtitle style (Fig. 2 ⑨) | Landscape / vertical / movie presets; font size, margins and font family are matched to the target language. |
| ASR device (Fig. 2 ⑩) | Auto (recommended) / CPU / CUDA. Release ASR VRAM from “Performance & preheat” when memory is tight. |
| Output selection | Click “Generate files” in the editor to multi-select: original-language subtitled video, translated video, the new `06_bilingual_hardsub.mp4` bilingual video, original SRT, translated SRT and bilingual SRT. Only the translated video is checked by default. `00_翻译配置.md` and `manifest.json` are always generated. The bilingual SRT includes every cue in the calibrated draft, including added and edited cues. |
| ASR gap fill (Fig. 2 ⑪) | On by default. Uses VAD to find “speech but no subtitle” gaps (≥2 s each) and re-transcribes them. Better coverage, slightly slower. |
| Glossary (Fig. 1 ⑥) | One `source term=translation` per line (`=>` also works). It is included in draft/review prompts and AI chat check files so the same term is translated consistently. |
| Performance & preheat (Fig. 1 ⑤) | Shows whether draft/review/speech models are loaded; actions: “Warm current task”, “Load ASR”, “Release ASR VRAM”, “Refresh status”. Ollama keep-alive defaults to 2 h (4 h, 8 h or forever also available). “On demand” only loads models this task needs. On 8 GB VRAM two translation models usually cannot stay resident together; the task loads them sequentially — this is a hardware limit. |

![Model picker](docs/readme/08-models-zh.png)

**Figure 8 — Model picker.** ① Draft / Review / Speech tabs; ② model cards with recommended/current badges, tag and size, strengths/applicability/not-recommended notes — click a card to select it; ③ actual model-store folder and “Open folder”.

## Subtitle calibration & export

When a job is “Ready to calibrate”, click **Calibrate subtitles** (Fig. 1 ⑧). Edits are saved automatically. Clicking “Generate files” opens a product multi-select dialog: `00_翻译配置.md` and `manifest.json` are fixed checked metadata rows (always generated); among the other products only the translated video is checked by default and you can multi-select the rest. Only selected products are generated, and old VoxSub-generated products that are not selected this time are removed; unrelated files in the folder are kept. The task-card “Generate directly” action shows no dialog and uses the same default (translated video + metadata).

Each new task folder under the output root is named **local task-creation time + original upload filename without its extension**, for example `20261222-135012-被困在失去她的那一天…_哔哩哔哩_bilibili`. Only characters Windows forbids in a name are replaced, trailing dots/spaces are removed, same-second duplicate names get `-2`, `-3`, and very long titles keep their first 80 characters. The task still keeps a fixed `export` subfolder for its outputs. **Recalibrating or clicking “Generate files” again always refreshes that task's own `export`**: same-name products are replaced, old VoxSub products that are no longer selected are removed, unrelated files are kept, and a failed export leaves the previous version intact. Existing tasks keep their old folder names and paths; they are never renamed or moved automatically.

![Subtitle calibration](docs/readme/03-editor-zh.png)

**Figure 3 — Subtitle editor.** ① Top actions: back, **Unify glossary**, **AI chat check**, Generate files; ② quick filters: All / Needs work / Empty / Edited; ③ per-cue editing: timing, source text, translation and per-cue split/merge/delete actions. Source and translation are editable; timings can be typed. ④ Original video preview with live translation styling and custom playback controls; ⑤ timeline: click to seek, drag blocks or both edge handles to change start/end; ⑥ right-side **Subtitle style / Position** inspector. Thin dividers with grab handles between the columns and above the timeline resize all three areas.

![Resizable editor panes](docs/readme/09-editor-resizable-zh.png)

**Figure 9 — Resizable panes and the timeline (earlier four-row example).** This early screenshot raises the timeline to 300 px and shows two group pairs; the current version supports up to three explicit track pairs and a 520 px maximum. Dividers support dragging, arrow-key nudges and double-click reset.

- **Subtitle timeline**: keep direct timecode entry and block dragging; dragging changes only the current cue and allows gaps before and after it. Time overlap is forbidden only **within the same track**: timecode input, dragging, Ctrl/Shift/Alt nudges and playhead alignment treat only same-track cues as collision neighbours, while different tracks may overlap freely. Dragging still snaps to the playhead, whole seconds and any track's edges; placement clamps only against same-track neighbours, and the 100 ms minimum duration is unchanged. The timeline gap readout also counts same-track neighbours only. A newly inserted cue inherits the anchor cue's track and ends no later than the next cue on that track; when that track has less than 100 ms of room, VoxSub tries the other available tracks in order and refuses to insert only if all three have no room. With a timeline cue focused, plain ←/→ (no modifiers) still seek the video back/forward by the selected control-bar step; Ctrl+←/→ moves the whole cue 100 ms, Shift+←/→ trims the end and Alt+←/→ trims the start. Ctrl+Shift+←/→ aligns its start to the playhead and Ctrl+Alt+←/→ aligns its end. ← only moves toward a playhead on the left and → toward one on the right, and both bars of the source/translation pair change together. A move that would leave less than 100 ms or overlap a same-track cue is rejected with the same-track validation notice. Without pinning, clicking a timeline cue selects it and seeks the playhead to that cue's start. Press J (editor-wide, except text fields, selects, dialogs and the open speed menu) or double-click the white handle on top of the playhead to pin or release the playhead. While pinned, clicking a cue bar only selects/focuses it and leaves the playhead where it is; the handle and line turn cyan and the hover hint explains how to release it. Ruler/track clicks, dragging the playhead handle, the progress slider, arrow-key seeking and playback still move the playhead and keep it pinned at the new position. The pin lasts only for the current editor session. The toolbar shows the selected cue's gaps. Legacy drafts that already contain overlapping cues are not silently moved. After deleting the selected cue, selection moves to whichever surviving boundary is closer to the current playhead — the previous cue's end or the next cue's start (ties prefer the next cue) — and the playhead lands on that boundary instead of jumping back to the first cue; deleting an unselected cue keeps the current selection and playhead. Press K once to scroll the timeline so the current playhead line is horizontally centered in the timeline viewport (time and playback state do not change; near the start/end it scrolls as far as possible). Press G (or click “G Center follow” in the timeline bar) to toggle continuous center-follow: playback and playhead moves keep the line centered. Right-clicking a timeline cue shows “Raise layer” / “Lower layer”: the whole cue (source + translation pair) cycles through three explicit tracks — layers 0(bottom)→1→2→0 on Raise and 0→2→1→0 on Lower — without changing timing. If the next track in the cycle already has a cue at that time, the move skips to the next free track; if all three tracks conflict it keeps the original track and shows a notice. All cues overlapping at a time are rendered; a higher layer draws above lower ones in the preview, hard-subtitle video and bilingual video (ASS layers 0/1/2). Empty tracks are hidden. On first reading an old draft, overlapping cues are spread across tracks 0/1/2 automatically (non-overlapping cues stay on bottom track 0); afterwards the track is fixed and can be changed by right-click. Existing same-track overlaps from older drafts are not rewritten automatically; move them to another track or adjust the timing to resolve them.
- **Playback shortcuts & speed**: with the editor open, Space toggles play/pause and ←/→ rewind or fast-forward by the step selected in the control bar (1s / 5s / 10s, default 5s). The video and timeline playhead move together, playback state is preserved while seeking, and seeks clamp at the start/end. While playing, the playhead line and preview follow the display refresh rate through `requestAnimationFrame` (about 60 fps on a 60 Hz display and higher on high-refresh displays; this test environment's rAF cap is 240 Hz); `timeupdate` still handles paused seeks. The playhead now moves with `translate3d`/`will-change` to reduce layout work. The speed menu opens above its trigger with seven options: 0.5X / 0.75X / 1X / 1.25X / 1.5X / 1.75X / 2X; it is remembered for the current editing session only. Space/arrows yield to subtitle text fields, input/select controls, progress/zoom sliders, the playhead slider itself (which keeps its original 100 ms arrow nudge), pane dividers, the open speed menu and dialogs; a focused timeline cue bar still lets plain arrows seek the video by the selected control-bar step. Zooming the timeline ruler adds finer minor ticks between labelled ticks according to the available pixel spacing.
- **Shortcut table**: both the main header (immediately after the Guide link) and the editor top-left next to “Back” have a Shortcuts button. Clicking opens a centered dark two-column modal with Playback / Timeline / Position groups listing all 16 keyboard and mouse actions as keycaps. Escape, clicking the backdrop or the × closes it; on narrow screens it collapses to one column and scrolls, keeping the editor's dark surface, cyan accent, rounding and type scale.
- **Subtitle style (Source / Translation slots)**: pick the Translation or Source slot in the right panel. Turning on “Show source above translation” enables an independent set of typography controls for the source subtitle — font, size, bold/italic/underline, colour, letter spacing and eight presets — with live preview and autosave into the task draft. The source slot starts centred above the translation, 11% of the frame height higher; switching it on again re-anchors it, while turning it off preserves the saved source styling. The top-left source badge remains. With the toggle off, the source subtitle neither appears in the preview nor is burned into the hard-subtitle video.
- **Per-cue subtitle position**: each cue stores independent X/Y for both the source and translation slots. The Position tab previews only the currently selected cue; drag or nudge with the arrow keys (Shift = 5%), use 3×3 snapping, bottom-center, reset or the X/Y fields — every position edit changes only this cue's active slot and leaves other cues untouched. Newly inserted cues use the global default position, not the previous cue's custom position; turning “Show source above translation” on again re-anchors each cue's source slot about 11% above its own translation. “Apply to all cues” copies only the active slot (translation or source) of the current cue to every cue in this video and also makes that X/Y the global default for new cues. Typography and presets remain global. Per-cue positions and layers apply to the editor preview and hard-subtitle videos including the new bilingual video; the original-language track, SRT and soft subtitles stay unchanged. Soft-subtitle jobs show a notice that these settings are not written to the soft track.
- **Resizable panes**: drag the divider between the left list and the preview to change their widths, or drag the divider above the timeline to change its height. The active divider glows cyan; it is keyboard-focusable, arrow keys move it by 16 px (Shift = 48 px), and double-click restores the default. Minimums are 480 px for the list, 380 px for the preview/style column, 192 px for the timeline (default 208 px, maximum 520 px), and 250 px for the main workspace; the effective sizes clamp automatically when the window, error banner or notice bar changes. A narrow list hides the toolbar hint and tightens its columns; both panels scroll vertically and the timeline scrolls horizontally/vertically as needed. The preference is stored globally in `localStorage` (`voxsub.editor-layout.v1`), persists across tasks and restarts, and is never written into task drafts.
- **Three track pairs and compact bars**: each cue still draws a source/translation pair, but each bar has a fixed 28 px height (5 px row gap, 10 px group gap) and never stretches with the pane. Each cue has a fixed track value 0/1/2 (bottom/middle/top); the timeline renders only non-empty tracks ordered 2→1→0 and hides empty tracks. On first reading an old draft, overlapping cues are spread across available tracks automatically (non-overlapping cues stay on bottom track 0); afterwards right-click Raise/Lower cycles through the three tracks. The default 208 px height shows the bottom pair; dragging the divider up to about 360 px or more fits all three track pairs (six bars) and the video thumbnail strip without vertical scrolling, with a 520 px maximum. Same-time overlapping cues can serve as on-image text translation bars without adding a new subtitle type: the same track cannot occupy the same time, while different tracks can overlap freely.
- Insert, split, merge and delete cues, or type a timecode directly. Merge only targets the next cue on the same track (the button is disabled when none exists); splitting keeps both halves on the original track.
- **Unify glossary**: scans subtitles with `source term=unified translation`, previews old → unified phrasing, and writes back only after you confirm. The glossary is saved into the task and included in AI chat check files/prompts. Cues it cannot rewrite automatically appear as “Needs unification” for manual editing or AI chat checking.
- Click **Generate files** when done.

Clicking “Generate files” in the editor opens the product multi-select dialog. `00_翻译配置.md` and `manifest.json` are fixed, always-generated metadata rows. Among the selectable products only the translated video is checked by default; multi-select any others as needed — at least one product must be chosen to generate. Only the selected products are written, and old VoxSub-generated products that are not selected this time are cleaned from the export folder (unrelated files are kept). The task-card “Generate directly” action has no dialog and uses the default: translated video plus metadata only.

| File | Content |
|---|---|
| `00_翻译配置.md` | Always generated: models, review settings, parameters and calibration statistics for this run |
| `manifest.json` | Always generated: product list, parameters and calibration metadata for this run |
| `01_original_with_subs.*` | Selectable, unchecked by default: original-language subtitled video (soft subtitles) |
| `02_translated_hardsub.mp4` or `02_translated_softsub.mkv` | Selectable, checked by default: translated hard-subtitle / soft-subtitle video (per the task's subtitle mode) |
| `06_bilingual_hardsub.mp4` | Selectable, unchecked by default: bilingual video. Keeps the original audio and always burns source and translation hard subtitles together, using both slots' styles and per-cue positions; independent of the “Show source above translation” toggle |
| `03_original.srt` / `04_translated.srt` | Selectable, unchecked by default: original-language / translated SRT |
| `05_bilingual.srt` | Selectable, unchecked by default: bilingual SRT with source + translation lines, regenerated from every calibrated cue including added, edited and overlapping cues |

## AI chat check workflow

This is an optional **manual review** loop: VoxSub never connects to or uploads to an external AI chat. It prepares the check file and validates/applies the revision you bring back.

![AI chat check](docs/readme/04-ai-chat-zh.png)

**Figure 4 — AI chat check.** ① prepare the check file and copy the prompt; ② import or paste the bilingual SRT returned by AI chat — VoxSub validates the diff before writing anything back.

1. **Prepare the check file** (Fig. 4 ①): in the subtitle editor click “AI chat check” → “Generate bilingual SRT + check TXT”. Files are written to the job's `work/ai-chat-review/`; the final `export/` is not created yet.
2. **Hand it to AI chat manually**: click “Copy prompt for AI chat”, open your preferred AI chat, upload `ai-chat-review.txt`, paste the prompt and ask for a **complete bilingual SRT**. The prompt includes the glossary. Cue count, order, timecodes and source text must remain unchanged.
3. **Bring the revision back** (Fig. 4 ②): click “Import revised SRT file” or “Paste SRT returned by AI chat”. VoxSub validates **cue count, order, timecodes and source text**; only translations may change. Any error blocks the import and lists every problem while leaving current subtitles untouched. A red correction prompt can be copied next to the errors so AI chat can fix everything in one pass. After validation, the diff preview lets you tick individual suggestions; only “Apply” writes them into the draft.
4. **Stale checks**: editing subtitles after preparing the check file marks it stale; regenerate before importing again. Final videos/SRTs are always rendered by VoxSub from the calibrated draft — the AI-returned SRT is never copied straight to the export.

## Settings: output folder & runtime

Click the **gear** at top right.

![Settings](docs/readme/05-settings-zh.png)

**Figure 5 — Settings.** ① Output folder: default/custom badge, current path, Change folder, Restore default, Open folder; ② Tools & models: install folder, tools folder, models folder, Ollama models, speech models, and the button that opens the runtime setup wizard.

- **Change folder** immediately saves the new output folder. New jobs and exports go there; **existing jobs keep their original folder and remain viewable/editable/exportable**.
- Default output folder: `<install folder>\output` for packaged builds; `<project>\.voxsub-data\output` for development. The current path is always shown in the top bar and Settings.
- Missing folders are created automatically; a path that is not a folder or is not writable is rejected with a message.
- **Tools & models** normally live in `tools\` and `models\` under the install folder. If an environment variable of the same name already exists (for example, you set `OLLAMA_MODELS` yourself), VoxSub keeps using it. Settings and the wizard always show the **effective** paths.
- If the install folder is not writable, app-data folders are used instead and Settings shows a notice.

```text
<install folder>\
├─ VoxSub.exe
├─ tools\ollama\                    portable Ollama runtime
├─ models\
│  ├─ ollama\                       OLLAMA_MODELS (translation models)
│  ├─ faster-whisper\               VOXSUB_ASR_MODEL_DIR
│  ├─ qwen3-asr-1.7b\               VOXSUB_QWEN_ASR_MODEL_DIR (optional)
│  └─ hf-cache\                     HF_HOME
├─ output\                          default output folder (change in Settings)
└─ resources\
   ├─ ffmpeg\  python\  translator-core\
   └─ scripts\setup-runtime.ps1
```

## Run from source & build

Requires Windows, Node.js 20+ and npm. Runtime setup/models still work through the wizard (or point `VOXSUB_*` variables at existing folders).

```powershell
git clone https://github.com/Bulutor/VoxSub.git
cd VoxSub\apps\desktop
npm install
npm run build
npm start          # launch Electron with the production bundle
# or npm run dev   # Vite + Electron development mode
```

```powershell
# Build the NSIS installer: apps\desktop\release\VoxSub-0.3.0-x64.exe
cd VoxSub\apps\desktop
npm run dist:nsis

# Core tests
cd VoxSub
node --test --test-concurrency=1 packages/translator-core/test/*.test.mjs

# Rebuild the app icon (requires Pillow)
python apps\desktop\scripts\make-icon.py
```

Developer notes: [apps/desktop/README.md](apps/desktop/README.md); translation core: [packages/translator-core/README.md](packages/translator-core/README.md).

## Privacy, limits & FAQ

- **Local processing**: video, subtitles and model inference stay on your machine. VoxSub has no telemetry and never uploads content automatically; only when you manually hand a check file to an external AI chat does data leave your computer.
- **Consent before download**: the in-app wizard shows every URL and destination before any download starts; nothing is fetched until you tick the confirmation.
- **First download is large**: the portable Ollama runtime is ~1.8 GB, and models range from several GB to well over ten GB. Plan disk space and keep a network connection available.
- **VRAM**: an 8 GB GPU usually cannot hold Qwen3.5 4B and HY-MT1.5 7B together; VoxSub loads them sequentially. Check status, warm the current task or release ASR VRAM in “Performance & preheat”.
- **GPU encoding**: “Auto” tries GPU first and falls back to CPU (libx264) when unavailable.
- **Optional Qwen3-ASR** needs a separate Python environment and is not included by default; Faster-Whisper is enough for normal use. See developer notes for custom setups.
- **Limits**: Windows x64 installer only for now; the installer is unsigned; hard subtitles require re-encoding the whole video and are slower than soft subtitles.
