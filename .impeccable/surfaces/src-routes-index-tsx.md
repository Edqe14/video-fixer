---
version: 1
slug: "src-routes-index-tsx"
primary_target: "src/routes/index.tsx"
related_targets: []
---

# Surface brief: Video Fixer

- Scope: `/` (single-page local video repair bench)
- Mode: Operate
- Audience: one person on their own machine with a broken-duration video
- Job: drop files, see honest duration evidence, watch the queue work, take fixed MP4s
- Success: an upload moves from intake to a playable MP4, with before/after duration visible and disk cleanup under explicit control
- Constraints: Kumo UI components and semantic Kumo tokens; local only; single-worker FIFO queue; safe cleanup + per-item delete; system ffmpeg/ffprobe; storage under project `storage/`
- Proof: real before/after probes, packet-scan duration, live ffmpeg progress, preview/download of the fixed output
- Open decisions: none blocking; single worker, quality presets, and cleanup semantics answered by the user

## Direction contract

**THESIS:** A local repair bench that treats video duration as a live gate board: broken files arrive as a segmented intake pass, then queue as rows whose timecodes get corrected in public. It refuses the generic dropzone-plus-metric-cards converter page.

**OWN-WORLD:** Kumo semantic tokens only: canvas, base, elevated, recessed, tint, contrast, brand blue, and state colors for info/success/warning/danger. System sans at 14px for content; monospace tabular numerals only for timecodes and measured data. Kumo components for every control and overlay, with a dark contrast top bar as the one committed shell color and Kumo's status tints doing the state work.

**STORY:** The visitor drops a video, sees it become a numbered job on the board, watches reported duration face the real packet-derived duration, then watches the progress meter land on a valid, longer-than-expected fixed file. They preview or download it, and clear finished files when the bench gets heavy.

**FIRST VIEWPORT:** A compact contrast top bar (wordmark, engine badge, storage total, theme toggle). Immediately below, a full-width intake pass divided by hairlines into three segments: a large drop/browse zone (primary action), a quality segment, and a queue/runtime segment. The repair board begins beneath it, with one synthetic-looking but real empty state or first job row visible before the fold.

**FORM:** Structure 6 of the concept-seed surface hand (live gate board), seed:57ab1fd9a28a8896. Rows keep identity, status changes highlight in place, and completed rows carry a before → after duration ledger.

**FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
