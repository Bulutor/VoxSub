# VoxSub Subtitle Editor Guide

[简体中文](editor.md) · [English](editor.en.md) · [Back to README](../README.en.md)

The subtitle editor turns an ASR/translation draft into publishable subtitles. Click **Calibrate subtitles** on a task card to open it. Changes are saved automatically to the task's `work/translation.json`; when you click **Generate files**, every video and SRT is rebuilt from this calibrated draft.

![Subtitle editor (earlier UI screenshot)](readme/03-editor-zh.png)

*Screenshots show the Simplified Chinese UI; the control names below use the English interface labels.*

## Editing and filtering

- Edit each cue's source text, translation and start/end timecodes in the left list. Filter with **All / Needs work / Empty / Edited** at the top.
- Split, merge, insert or delete cues. **Merge** applies only to the next cue on the same track (the button is disabled when there is none); **Split** keeps both halves on the original track.
- Deleting the selected cue selects the neighbour closer to the playhead instead (the next cue wins a tie) and moves the playhead to that boundary. Deleting a different cue leaves the selection and playhead unchanged.
- Pending edits are saved before leaving the editor. If saving fails, the window stays open with an explanation so edits are not lost.

## Preview and playback

- The preview overlays subtitles live using the current styles and per-cue positions. The right inspector switches between **Style / Position**; the pane widths and timeline height are resizable.
- With the editor open, `Space` plays/pauses and `← / →` rewinds or fast-forwards by the step chosen in the control bar (1s / 5s / 10s, default 5s). Seeking while playing keeps playing, clamped at the start/end. During playback the playhead and preview update at the display refresh rate.
- The control-bar speed menu offers 0.5X / 0.75X / 1X / 1.25X / 1.5X / 1.75X / 2X. The choice lasts for the current editing session only.
- Editing shortcuts yield to native behaviour in text fields, inputs/selects, progress and zoom sliders, pane dividers, the focused playhead, an open speed menu and dialogs. When a timeline cue bar is focused, plain `← / →` still seeks the video.

## Shortcuts and playhead

The **Shortcuts** button in the main header and the one beside **Back** in the editor open the same cheat sheet (Figure 10), grouped into the following 16 actions.

![Shortcut cheat sheet](readme/10-shortcuts-zh.png)

**Figure 10 — Editor shortcut cheat sheet.** Three groups: Playback, Timeline, Position; close with `Esc`, the backdrop or the × button.

| Focus / target | Key or mouse action | Effect |
|---|---|---|
| Editor-wide | `Space` | Play / pause |
| Editor-wide (except editable controls and dialogs) | `← / →` | Seek backward / forward by the control-bar step |
| Editor-wide (except text fields, selects, dialogs, speed menu) | `K` | Center the current playhead line once without changing time or playback |
| Editor-wide (same exclusions) | `G`, or **G Center follow** in the timeline toolbar | Toggle continuous center-follow |
| Editor-wide (same exclusions) | `J`, or double-click the white handle above the playhead | Pin / unpin the playhead line |
| Focused playhead | `← / →`; `Shift + ← / →` | Nudge 100 ms; 1000 ms |
| Focused cue bar | `Ctrl + ← / →` | Move the whole source + translation pair by 100 ms |
| Focused cue bar | `Shift + ← / →` | Change the cue end by 100 ms |
| Focused cue bar | `Alt + ← / →` | Change the cue start by 100 ms |
| Focused cue bar | `Ctrl + Shift + ← / →` | Align the cue start to the playhead line |
| Focused cue bar | `Ctrl + Alt + ← / →` | Align the cue end to the playhead line |
| Timeline cue bar | Right-click | Raise / lower across the three tracks |
| Focused preview subtitle (Position tab) | `← / → / ↑ / ↓`; `Shift + arrow` | Move the active slot of the current cue by 1%; 5% |
| Preview subtitle (Position tab) | Drag | Move the active slot of the current cue, snapping to the 3×3 guides |

More behaviour:

- **Unpinned**, clicking a timeline cue also moves the playhead to that cue's start. **Pinned**, clicking a cue only selects it and does not pull the line back; the handle and line turn cyan and hover/prompt explain how to unpin. Clicking the ruler/tracks, dragging the handle, using the progress bar or arrow seeks, and playback still move the line while keeping it pinned. Pinning lasts only for the current editor session.
- **Align to playhead** moves only toward the line: press `←` when the playhead is on the left and `→` when it is on the right; the source and translation bars change together. A result shorter than 100 ms or overlapping a same-track cue is rejected with a validation message.
- `K` centers once without changing time or playback and clamps the scroll near the ends. After `G` is enabled, the timeline keeps the playhead centered while playing or moving.

## Three-track timeline and resizable layout

![Three track pairs and resizable timeline](readme/09-editor-resizable-zh.png)

**Figure 9 — Three explicit track pairs (test-fixture demonstration).** The timeline can grow to 520 px, enough to show all three source/translation pairs and the thumbnail area; empty tracks are hidden.

- Every cue has a fixed track: `0` bottom, `1` middle, `2` top. The timeline draws `2 → 1 → 0` from top to bottom and renders only non-empty tracks. Higher tracks sit above lower ones in the preview, hard-subtitle video and bilingual video.
- Dragging a bar or either edge handle changes only that cue and **allows gaps**. Dragging snaps to the playhead, whole seconds and edges on any track. The minimum duration is 100 ms.
- **Overlap is forbidden within one track but allowed across tracks**, so several lines or on-image text banners can appear together. Timecode entry, dragging, keyboard nudges and playhead alignment consider only same-track cues as collision neighbours. The toolbar's before/after gap readout also counts only same-track neighbours.
- Right-click a bar and choose **Raise / Lower**: Raise cycles `0 → 1 → 2 → 0`; Lower cycles `0 → 2 → 1 → 0`. If the target track is occupied during that interval, VoxSub skips along the cycle to the next free track; if all three are busy, the cue stays put with a notice.
- A newly inserted cue first inherits the anchor cue's track. If that track has less than 100 ms of room, it tries the other available tracks in order; insertion is refused only when none of the three can fit.
- When reading an old draft, overlapping cues are first spread across free tracks (non-overlapping cues stay on the bottom track); after that, track placement is yours to control. Pre-existing **same-track overlaps are never moved silently** — move those cues to another track or adjust their times manually.
- Drag the divider between the list and preview, or the one above the timeline, to resize. A focused divider nudges 16 px per arrow press (`Shift`: 48 px); double-click resets it. Minimums are 480 px for the list, 380 px for the right inspector, 250 px for the main workspace and 192–520 px for the timeline (default 208 px); sizes clamp automatically when the window or notice bars change. The layout lives in global `localStorage` (`voxsub.editor-layout.v1`), not in the task draft.

## Subtitle styles and per-cue positions

![Per-cue position and bilingual source slot](readme/12-editor-position-zh.png)

**Figure 12 — Position tab and bilingual slots.** The source and translation have separate styles and positions. Here “Show source above translation” is on, showing the translation slot's position values and available actions.

- **Two independent style slots**: On the **Style** tab, choose **Translation** or **Source**. Set font, size, bold/italic/underline, colour, letter spacing and one of eight presets, with live preview and autosave. Typography is global for that slot across the current video.
- **Show source above translation**: When enabled, a source subtitle with its own style appears above the translation, centred and about 11% of the frame height higher by default. Turning it back on re-anchors every source slot above its translation; turning it off keeps the saved style but stops drawing or burning the source subtitle. The source badge remains at the top-left of the preview.
- **Per-cue positions**: Every cue stores independent X/Y for both source and translation. The **Position** tab previews only the selected cue. Drag the subtitle, nudge with the arrow keys, use the 3×3 snap guide, bottom-center, reset or type X/Y percentages. Any position edit changes only the active slot of the current cue.
- **Apply to all cues** copies only the active slot's X/Y from the selected cue to every cue in the video and makes it the global default for new cues. Inserted cues use the global default rather than inheriting the previous cue's custom position.
- Typography and colours remain global; **per-cue positions and track layers** affect the editor preview and hard-subtitle videos (including the bilingual video). The original-language video track, SRTs and soft subtitles do not store this styling/positioning; soft-subtitle jobs show a notice in the panel.

## Glossary unification

- A glossary has one `source term=translation` per line; `=>` also works. The glossary is included in draft and review prompts and in AI chat check files generated afterwards.
- Click **Unify glossary** in the editor to scan subtitles using the glossary and preview the “old translation → unified translation” replacements. Confirming writes only the translations. Entries that cannot be rewritten automatically are listed as needs unification for manual editing or an AI chat check.
- Applying unified translations or saving the glossary marks an existing AI chat check package **stale**. Regenerate it before importing another revision; the new translations and glossary are not written into the old package automatically.

## Before export

When editing is finished, click **Generate files** at the top-right of the editor and choose the video/SRT products you want; once generation completes, return to the task card and click **Open folder**. Only the translated video is selected by default; `00_翻译配置.md` and `manifest.json` are always generated. See [Generate files in the project README](../README.en.md#generate-files) for the product list, replacement rules and task-folder naming.
