# Tests: fixtures & end-to-end harness

The scripts in `scripts/` verify the real API against real ffmpeg:

- `scripts/make-fixtures.mjs` generates deterministic test videos (system `ffmpeg`/`ffprobe` required).
- `scripts/e2e.mjs` drives the HTTP API end-to-end (Node 24, no third-party dependencies).
- `tests/backend-server.test.ts` unit-tests range parsing, filename cleaning, duration evidence, zero-run detection, and restart recovery with fake tools.

## 1. Generate fixtures

```bash
pnpm fixtures
# or: node scripts/make-fixtures.mjs [target-dir] [--target-seconds=3]
```

Outputs go to `/tmp/opencode/video-fixer-fixtures` by default:

| file | what it is |
| --- | --- |
| `good.mp4` | 12s H.264/AAC, honest header (reported ≈ scanned ≈ 12s) |
| `broken-duration.mp4` | valid 12s media whose `mvhd`/`mdhd`/`tkhd` durations are patched to 3s: ffprobe reports 3s while packets run ~12s |
| `video-only.mp4` | 12s H.264 with no audio stream |
| `tiny-6s.mp4` | 6s H.264/AAC, for queue/cancel/retry checks |
| `not-a-video.mp4` | garbage bytes that must fail cleanly |

The generator self-verifies the broken fixture: reported ≈ 3s, packet scan ≈ 12s, and exits non-zero if that is wrong. `FFMPEG_PATH` / `FFPROBE_PATH` override the binaries.

## 2. Unit tests

```bash
pnpm test:backend
```

## 3. Start an isolated server

Use a throwaway storage directory and a port other than the default 3000 so real jobs are untouched:

```bash
STORAGE_DIR=/tmp/video-fixer-e2e-storage \
  pnpm exec vite dev --port 3100 --host 127.0.0.1
```

If another Vite dev server is already running for this project, add `--bypass-lock` to the command above.

## 4. Run the end-to-end checks

In a second terminal:

```bash
BASE_URL=http://127.0.0.1:3100 pnpm test:e2e
# or: node scripts/e2e.mjs http://127.0.0.1:3100
```

`BASE_URL` defaults to `http://127.0.0.1:3100`; `FIXTURES_DIR` defaults to `/tmp/opencode/video-fixer-fixtures`. The script waits up to 120s per job and exits non-zero with a failure list if any check breaks. Stop the isolated server when finished.

## What the E2E checks prove

| # | Check | Proves |
| --- | --- | --- |
| 1 | `GET /api/system` | tools ready, single-worker queue, upload limit and allowed extensions |
| 2 | upload `broken-duration.mp4` | raw streaming `POST /api/jobs` returns `201 { job }`; `sourceBytes` matches the upload |
| 3 | broken job completes | probe + packet scan + recode; `evidence.broken === true`, reported ≈ 3s, scanned ≈ 12s, fixed output ≈ 12s, `outputBytes > 0` |
| 4 | preview without Range | `200`, `video/mp4`, `Accept-Ranges: bytes`, full body starts with MP4 `ftyp` |
| 5 | preview with Range | `bytes=0-99` and suffix `bytes=-10` return `206` with correct `Content-Range`; unsatisfiable returns `416` with `bytes */size` |
| 6 | download | `?download=1` sends `Content-Disposition: attachment` with RFC 5987 `filename*` |
| 7 | `video-only.mp4` | silent videos recode successfully with no audio stream |
| 8 | `not-a-video.mp4` | garbage input fails with a clean user-facing error and no output file |
| 9 | invalid filename | `bad.txt` is rejected with `400`/`415` |
| 10 | invalid quality | `quality=ultra` is rejected with `400` |
| 11 | missing job | `404` JSON error |
| 12 | delete | terminal job and its files are removed, then the job returns `404` |
| 13 | cancel + retry | queued job can be cancelled, retried, and completed |
| 14 | cleanup | removes terminal jobs only; active and queued jobs survive |

## Source damage tests (manual)

The app rejects physically damaged uploads instead of labelling them "Fixed":

- **Zero-filled payload:** any contiguous block of at least 2 MiB of zero bytes rejects the job before encoding with the byte range in the error.
- **Missing/corrupt frames:** after encoding, the worker compares source and output frame counts. If more than 20% (and at least 30 frames) of the video or audio track disappeared during decode, the job fails, the partial output is removed, and the original upload is kept.

`findSignificantZeroRun` is covered by `pnpm test:backend`. For an end-to-end check, copy a valid MP4, overwrite a multi-megabyte region of its `mdat` with zeros, upload it, and confirm the job ends `failed` with a message about the zero block rather than `completed`.
