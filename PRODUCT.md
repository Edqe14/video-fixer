# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

TanStack Start (React + Vite), Kumo UI (`@cloudflare/kumo`) with Tailwind CSS v4, local Node server, system `ffmpeg` and `ffprobe`.

## Users

A single person running the tool on their own machine (the project owner) who has a video whose duration metadata is wrong — a file that stops early, loops, repeats, or will not seek correctly — and wants a clean, playable copy without opening a terminal.

## Product Purpose

Intake video files, recode them with ffmpeg to restore honest duration and timestamps, show what was wrong and what changed, and keep the fixed files available locally. Success means a broken-duration upload ends as a valid MP4 whose probed duration matches its real content, with visible per-job status, progress, and queue position throughout.

## Positioning

A local-only repair bench, not a cloud converter: originals and repaired files stay inside the project directory, there is no account or upload quota, the before/after duration evidence is shown per job, and cleanup is an explicit manual action.

## Operating Context

Runs locally via `pnpm dev` (or the production build). Files live under `storage/` in the project directory. The user drops one or more videos, watches them move through a single-worker queue, can cancel or delete jobs, preview or download completed files, and cleans up finished jobs and their files when done. Assumption (no separate answer round): single worker, sequential FIFO queue chosen by the user; safe cleanup leaves active jobs untouched and supports per-item deletion.

## Capabilities and Constraints

- Local only; no authentication.
- Accepts video uploads and streams them to disk without loading whole files into memory.
- Probes reported durations and scans packet timestamps so broken header durations are detected and progress uses the real content length.
- Recodes video to H.264 (`libx264`, `yuv420p`) and audio to AAC in a fresh MP4 with fast-start metadata; files without audio remain valid.
- Queue supports upload in progress, queued, probing, processing, completed, failed, and cancelled states; live percent, processed time, speed, and ETA.
- Completed jobs can be previewed with range requests and downloaded. Terminal jobs can be deleted individually; bulk cleanup removes only terminal jobs and their files.
- System ffmpeg/ffprobe are required; `FFMPEG_PATH` and `FFPROBE_PATH` override binary locations.
- Job metadata is persisted in `storage/jobs.json`; jobs interrupted by a server restart fail cleanly rather than disappearing.

## Brand Commitments

User-pinned UI system: Kumo UI components (`@cloudflare/kumo`) and semantic Kumo tokens. Tone: plain, precise, local-tool confidence. No decorative Cloudflare branding or claims.

## Evidence on Hand

No supplied media or brand assets. Verification fixtures are generated locally (synthetic test video with a deliberately corrupted MP4 header), not shipped as product content.

## Product Principles

1. Show the truth of the file: reported duration versus real content, before and after.
2. Never hide a state: every job explains where it is, why it failed, or what to do next.
3. Keep the user in control of disk: files stay local, and deletion is explicit.
4. Prefer predictable queue progress over parallel CPU thrash.
5. Stay repairable: isolate ffmpeg plumbing from the queue and API so failures are specific and recoverable.

## Accessibility & Inclusion

Keyboard-operable upload and job actions, visible focus, semantic controls from Kumo/Base UI, status text that does not rely on color alone, and reduced-motion support.
