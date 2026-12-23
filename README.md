# Video Fixer

A local-only video repair bench built with [TanStack Start](https://tanstack.com/start), [Kumo UI](https://github.com/cloudflare/kumo), and system `ffmpeg`.

Videos with broken duration metadata — a header claiming a few seconds while the content runs much longer, files that loop or stop early, or files with no usable duration at all — are probed, compared against their real packet timestamps, and recoded into a clean H.264/AAC MP4 with honest timestamps and fast-start metadata.

Everything stays on this machine and inside this project's `storage/` directory. There is no auth, no cloud upload, and no automatic deletion: you clean up files when you choose.

## Requirements

- Node.js 22.12 or newer (tested on Node 24)
- `ffmpeg` and `ffprobe` on `PATH`, with `libx264` and `aac` encoders
- pnpm

```bash
ffmpeg -version
ffprobe -version
```

If the binaries live somewhere else, set `FFMPEG_PATH` and `FFPROBE_PATH` before starting the app.

## Run it

```bash
pnpm install
pnpm dev
```

Open <http://localhost:3000>. The dev server binds `0.0.0.0:3000`, so it is also reachable from LAN and Tailscale addresses. There is no auth: keep it on a trusted network.

For a production build:

```bash
pnpm build
pnpm start
```

`pnpm start` serves the built client and server on `0.0.0.0:3000` by default (`PORT=4000 pnpm start` to change the port).

## What the page does

- **Intake pass** — drop videos or click **Browse videos**. Pick a recode preset (`Fast`, `Balanced`, or `High`) before uploading. Multiple files upload one after another in selection order.
- **Repair board** — a single FIFO worker moves each job through `queued → probing → processing → finalizing → completed` (or `failed` / `cancelled`). Rows show:
  - **Header** duration: what the container metadata claims
  - **Content** duration: where the actual video packets end
  - **Fixed** duration: the duration of the recoded MP4
  - live percent, processed time, speed, and ETA while encoding
- **Actions** — completed jobs can be previewed in a dialog and downloaded; active or queued jobs can be cancelled; failed or cancelled jobs can be retried from the original upload; terminal jobs can be deleted with their files.
- **Clean up finished** — removes completed, failed, and cancelled jobs together with their originals and outputs. Active and queued jobs are left untouched. The button opens a confirmation dialog first.

A job is marked as a duration mismatch when the header duration is missing, or when the packet scan differs from the header by more than one second and more than 2%. Even files whose header looks fine are recoded into a fresh H.264/AAC MP4, so the output is always rebuilt rather than remuxed.

### When the source is already damaged

Recoding fixes bad timing and metadata; it cannot recreate bytes that are missing from the upload. The worker checks for two forms of physical damage and fails the job with a specific explanation instead of producing a broken "fixed" file:

- **Zero-filled blocks:** a solid run of at least 2 MiB of NUL bytes anywhere in the source (common in interrupted downloads and bad copies). The error reports the byte range.
- **Lost frames:** after encoding, output video/audio frame counts are compared with the source. If more than 20% (and at least 30) of either track was dropped during decode, the partial output is removed and the job fails.

In both cases the original upload is kept so you can inspect it or delete the job, and the message tells you to download or copy the original again.

## How it works

```
src/
  routes/
    index.tsx                 page shell + main UI composition
    api/                      TanStack Start server routes (JSON + raw file streaming)
  components/                 Kumo-based UI pieces
  hooks/                      client polling, uploads, actions
  server/
    ffmpeg.ts                 probe, packet scan, recode process + progress parser
    queue.ts                  single-worker queue, persistence, cleanup, cancel/retry
    http.ts                   JSON errors + ranged file responses
    config.ts                 storage paths, limits, tool checks
  lib/
    types.ts                  shared API/domain types
    media.ts                  quality presets and upload rules shared with the client
    format.ts                 timecode, byte, speed, ETA, and date formatters
    api.ts                    typed fetch/XHR helpers
scripts/
  make-fixtures.mjs           generates good + broken-duration test videos
  e2e.mjs                     end-to-end API checks against a running server
storage/                      created at runtime (gitignored)
  jobs.json                   persisted queue state
  uploads/<jobId>/source.<ext>
  outputs/<jobId>/<name>-fixed.mp4
  tmp/                        in-flight uploads
```

The recode command is equivalent to:

```bash
ffmpeg -hide_banner -nostdin -y -loglevel error -progress pipe:1 -nostats \
  -fflags +genpts -err_detect ignore_err -i input.mp4 \
  -map 0:v:0 -map 0:a:0? -map_metadata -1 -map_chapters -1 -sn -dn \
  -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p \
  -c:a aac -b:a 192k -movflags +faststart -avoid_negative_ts make_zero \
  -max_muxing_queue_size 4096 -f mp4 output.part.mp4
```

`-fflags +genpts` regenerates missing timestamps, the full re-encode resets the timeline and writes correct container durations, and `+faststart` moves the index to the front for browser playback. The audio flags are omitted for silent videos.

Queue progress is parsed from ffmpeg's `-progress pipe:1` output. The progress denominator uses the packet-scanned content duration when available, so a file whose header claims 3 seconds but contains 12 seconds of video does not sit at 100% after 3 seconds.

### Persistence and restart behavior

- `storage/jobs.json` stores the queue, ticket counter, and revision.
- If the server stops while a job is encoding or probing, that job is marked **failed** on the next start (`Interrupted by server restart. Retry to run it again.`). Its original upload is kept so **Retry** works.
- Jobs that were still `queued` continue through the queue on restart.
- Corrupt or missing `jobs.json` starts with a clean queue instead of crashing.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `FFMPEG_PATH` | `ffmpeg` | ffmpeg binary |
| `FFPROBE_PATH` | `ffprobe` | ffprobe binary |
| `STORAGE_DIR` | `storage` | runtime data directory; relative paths resolve from the project directory (the current working directory) |
| `MAX_UPLOAD_BYTES` | `8589934592` (8 GiB) | per-file upload limit |
| `PORT` | `3000` | port for `pnpm start` (srvx) |

`STORAGE_DIR` and `MAX_UPLOAD_BYTES` are read by the server at startup. `FFMPEG_PATH` / `FFPROBE_PATH` are validated by the system status endpoint.

## API

All endpoints are local, unauthenticated, and same-origin. JSON errors use `{ "error": "message", "code"?: "..." }` with an appropriate HTTP status.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/system` | ffmpeg/ffprobe availability and version, storage usage/free space, limits, queue concurrency |
| `GET` | `/api/jobs` | jobs in board order plus queue summary and revision |
| `POST` | `/api/jobs?filename=...&quality=fast\|balanced\|high` | raw binary upload body; streams to disk and enqueues; returns `201 { job }` |
| `GET` | `/api/jobs/:jobId` | one job |
| `DELETE` | `/api/jobs/:jobId` | delete a terminal job and its files |
| `POST` | `/api/jobs/:jobId/cancel` | cancel a queued or active job |
| `POST` | `/api/jobs/:jobId/retry` | requeue a failed or cancelled job from its original upload |
| `GET` | `/api/jobs/:jobId/file` | stream the fixed MP4 inline; supports single HTTP ranges (required for browser seeking) |
| `GET` | `/api/jobs/:jobId/file?download=1` | same file as an attachment with the original name plus `-fixed.mp4` |
| `POST` | `/api/cleanup` | remove all terminal jobs and their files; active/queued jobs are kept |

Uploads accept `video/*` or binary bodies; the file extension must be one of `.mp4`, `.m4v`, `.mov`, `.mkv`, `.webm`, `.avi`, `.ts`, `.mts`, `.m2ts`, `.mpg`, `.mpeg`, `.3gp`, `.flv`, `.wmv`, or `.ogv`. ffprobe decides whether the contents are actually a decodable video, so a renamed non-video becomes a failed job with a readable error rather than a crash.

## Cleanup and storage

- Nothing is deleted automatically except in-flight temp files and partial outputs of failed/cancelled jobs.
- **Delete** on a finished/failed/cancelled row removes that job's original and output.
- **Clean up finished** removes all terminal jobs and their files. The server responds with `{ removed, freedBytes, keptActive }`.
- To wipe everything, stop the server and remove the storage directory (`rm -rf storage`) — the app recreates it on the next request.
- A manually deleted output file makes preview/download return `404`; delete the job row to tidy the board.

## Verification

Generate synthetic fixtures (including an MP4 whose header claims 3 seconds while its packets run 12):

```bash
pnpm fixtures
```

The generator writes to `/tmp/opencode/video-fixer-fixtures` by default; pass a directory as the first argument to change that.

Start an isolated server and run the end-to-end checks in another terminal:

```bash
pnpm test:backend

STORAGE_DIR=/tmp/video-fixer-e2e-storage pnpm exec vite dev --port 3100 --host 127.0.0.1
BASE_URL=http://127.0.0.1:3100 pnpm test:e2e
```

Type checking and production build:

```bash
pnpm typecheck
pnpm build
```

See [`tests/README.md`](tests/README.md) for details on what the harness checks.

## Limitations

- Single worker, one job at a time by design. A huge queue takes as long as the sum of its encodes.
- Output is always MP4 (H.264 video + AAC audio). That is the most portable way to repair duration, but it is not a general transcoder: no resolution, bitrate, subtitle, or codec controls.
- Uploads are buffered to disk, not memory, but a single upload is still limited by disk space and `MAX_UPLOAD_BYTES`.
- The app trusts localhost. Do not expose it to the public internet; there is no auth, CSRF protection, or upload malware scanning.
- Physically damaged uploads (zero-filled payload blocks or large frame loss) are rejected with a clear reason; recoding cannot recover missing data. Re-download or re-copy the original if this happens.
- Other streams that ffmpeg cannot decode fail with ffmpeg's error in the job row; **Retry** only helps once the underlying issue (disk space, bad file, missing encoder) is resolved.
- Do not run two server processes against the same `STORAGE_DIR`. They will race on `jobs.json` and overwrite each other's temp uploads.
