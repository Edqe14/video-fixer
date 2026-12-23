#!/usr/bin/env node
/**
 * e2e.mjs — end-to-end verification for the Video Fixer HTTP API.
 *
 * Node 24 only (uses global fetch + web ReadableStream for raw streaming
 * upload). No third-party dependencies.
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:3100 node scripts/e2e.mjs
 *   node scripts/e2e.mjs http://127.0.0.1:3102   (positional BASE_URL)
 *
 * Env:
 *   BASE_URL         target server (default http://127.0.0.1:3100)
 *   FIXTURES_DIR     dir with make-fixtures.mjs output
 *                    (default /tmp/opencode/video-fixer-fixtures)
 *
 * Generous polling timeouts; exits non-zero if any check fails.
 */

import { createReadStream, statSync, existsSync } from 'node:fs'
import { Readable } from 'node:stream'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

const BASE_URL = (process.argv[2] || process.env.BASE_URL || 'http://127.0.0.1:3100').replace(/\/+$/, '')
const FIXTURES_DIR = process.env.FIXTURES_DIR || '/tmp/opencode/video-fixer-fixtures'

const fixture = (name) => path.join(FIXTURES_DIR, name)
const TERMINAL = new Set(['completed', 'failed', 'cancelled'])
const isTerminal = (status) => TERMINAL.has(status)

// --- tiny helpers ----------------------------------------------------------
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function near(actual, expected, tolerance, message) {
  if (typeof actual !== 'number' || !Number.isFinite(actual)) {
    throw new Error(`${message}: expected ~${expected}, got ${actual}`)
  }
  if (Math.abs(actual - expected) > tolerance) {
    throw new Error(`${message}: expected ~${expected} (±${tolerance}), got ${actual}`)
  }
}

async function readJson(response) {
  const text = await response.text()
  try {
    return text ? JSON.parse(text) : null
  } catch {
    return { raw: text }
  }
}

async function api(pathname, options = {}) {
  const url = new URL(pathname, BASE_URL)
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
  }
  const response = await fetch(url, {
    method: options.method ?? 'GET',
    headers: options.headers,
    body: options.body,
    duplex: options.body ? 'half' : undefined,
    signal: options.signal,
  })
  const body = await readJson(response)
  return { status: response.status, headers: response.headers, body }
}

async function getJobs() {
  const result = await api('/api/jobs')
  assert(result.status === 200, `GET /api/jobs returned ${result.status}: ${JSON.stringify(result.body)}`)
  return result.body
}

async function findJob(id) {
  const data = await getJobs()
  return data.jobs.find((job) => job.id === id) ?? null
}

async function waitForJob(id, predicate, timeoutMs, description) {
  const start = Date.now()
  let last = null
  while (Date.now() - start < timeoutMs) {
    last = await findJob(id)
    if (last && predicate(last)) return last
    await sleep(350)
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${description}. Last seen: ${JSON.stringify(last)}`)
}

async function waitForTerminal(id, timeoutMs = 120_000, description = 'job to finish') {
  return waitForJob(id, (job) => isTerminal(job.status), timeoutMs, description)
}

async function uploadFile(filePath, filename, quality = 'balanced') {
  assert(existsSync(filePath), `fixture missing: ${filePath}`)
  const size = statSync(filePath).size
  const result = await api('/api/jobs', {
    method: 'POST',
    query: { filename, quality },
    headers: { 'Content-Type': 'video/mp4' },
    body: Readable.toWeb(createReadStream(filePath)),
  })
  return { status: result.status, headers: result.headers, body: result.body, size }
}

async function fetchFileRange(jobId, { download = false, range = null } = {}) {
  const url = new URL(`/api/jobs/${encodeURIComponent(jobId)}/file`, BASE_URL)
  if (download) url.searchParams.set('download', '1')
  const headers = range ? { Range: range } : {}
  const response = await fetch(url, { headers })
  const buf = Buffer.from(await response.arrayBuffer())
  return { status: response.status, headers: response.headers, buf }
}

function evidenceReported(evidence) {
  if (!evidence) return null
  return evidence.reportedSeconds ?? evidence.reported ?? null
}
function evidenceScanned(evidence) {
  if (!evidence) return null
  return evidence.scannedSeconds ?? evidence.scanned ?? null
}

// --- harness ---------------------------------------------------------------
const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`  ✓ ${name}`)
  } catch (error) {
    results.push({ name, ok: false, error })
    console.log(`  ✗ ${name}\n      ${error.message}`)
  }
}

// --- shared state ----------------------------------------------------------
const state = {
  brokenJobId: null,
  brokenOutputBytes: null,
  videoOnlyJobId: null,
  notVideoJobId: null,
  retryJobId: null,
}

async function main() {
  console.log(`BASE_URL     : ${BASE_URL}`)
  console.log(`FIXTURES_DIR : ${FIXTURES_DIR}\n`)

  // 1. reachability + system info
  await check('GET /api/system reports ready tools', async () => {
    const result = await api('/api/system', { signal: AbortSignal.timeout(8000) })
    if (result.status !== 200) {
      throw new Error(`server not reachable or /api/system failing (${result.status})`)
    }
    const system = result.body
    assert(system && typeof system === 'object', 'system body missing')
    assert(system.toolsReady === true, `toolsReady should be true, got ${system.toolsReady}`)
    assert(system.ffmpeg && system.ffmpeg.available, 'ffmpeg should be available')
    assert(system.ffprobe && system.ffprobe.available, 'ffprobe should be available')
    assert(typeof system.limits?.maxUploadBytes === 'number', 'limits.maxUploadBytes missing')
    assert(Array.isArray(system.limits?.allowedExtensions), 'limits.allowedExtensions missing')
    assert(system.queue?.concurrency === 1, `queue.concurrency should be 1, got ${system.queue?.concurrency}`)
    console.log(`      ffmpeg ${system.ffmpeg.version}, ffprobe ${system.ffprobe.version}`)
  })

  // 2. upload broken-duration.mp4
  await check('upload broken-duration.mp4 returns 201 with queued job', async () => {
    const result = await uploadFile(fixture('broken-duration.mp4'), 'broken-duration.mp4')
    assert(result.status === 201, `expected 201, got ${result.status}: ${JSON.stringify(result.body)}`)
    const job = result.body?.job
    assert(job && job.id, 'response missing job.id')
    assert(job.status === 'queued', `expected queued, got ${job.status}`)
    assert(job.sourceBytes === result.size, `sourceBytes ${job.sourceBytes} != uploaded ${result.size}`)
    assert(job.quality === 'balanced', `quality should be balanced, got ${job.quality}`)
    state.brokenJobId = job.id
    console.log(`      job ${job.id} #${job.sequence} (${job.sourceBytes} bytes)`)
  })

  // 3. broken job completes with correct evidence
  await check('broken-duration job completes: broken=true, reported ~3s, scanned ~12s, output ~12s', async () => {
    const job = await waitForTerminal(state.brokenJobId, 120_000, 'broken job to complete')
    assert(job.status === 'completed', `expected completed, got ${job.status} (error: ${job.error})`)
    const evidence = job.evidence
    assert(evidence, 'evidence missing')
    assert(evidence.broken === true, `evidence.broken should be true, got ${JSON.stringify(evidence)}`)
    near(evidenceReported(evidence), 3, 0.2, 'reported duration')
    near(evidenceScanned(evidence), 12, 0.6, 'scanned duration')
    assert(job.output, 'output missing on completed job')
    near(job.output.durationSeconds, 12, 0.6, 'output duration')
    assert(Number.isFinite(job.outputBytes) && job.outputBytes > 0, `outputBytes should be > 0, got ${job.outputBytes}`)
    assert(job.output.video, 'output should have a video stream')
    state.brokenOutputBytes = job.outputBytes
    console.log(`      header ${evidenceReported(evidence)}s → content ${evidenceScanned(evidence)}s → fixed ${job.output.durationSeconds}s (${job.outputBytes} bytes)`)
  })

  // 4. preview: no-range 200
  await check('preview (no Range) returns 200, video/mp4, Accept-Ranges, full length', async () => {
    const size = state.brokenOutputBytes
    const result = await fetchFileRange(state.brokenJobId)
    assert(result.status === 200, `expected 200, got ${result.status}`)
    const type = result.headers.get('content-type') ?? ''
    assert(type.startsWith('video/mp4'), `expected video/mp4, got ${type}`)
    assert((result.headers.get('accept-ranges') ?? '').toLowerCase().includes('bytes'), 'missing Accept-Ranges: bytes')
    assert(result.buf.length === size, `no-range body length ${result.buf.length} != outputBytes ${size}`)
    assert(result.buf.subarray(4, 8).toString('ascii') === 'ftyp', 'body does not start with MP4 ftyp box')
  })

  // 5. preview: Range requests (206 + 416)
  await check('preview Range: 206 for bytes=0-99 and suffix, 416 for unsatisfiable', async () => {
    const size = state.brokenOutputBytes

    const first = await fetchFileRange(state.brokenJobId, { range: 'bytes=0-99' })
    assert(first.status === 206, `bytes=0-99 expected 206, got ${first.status}`)
    assert(first.headers.get('content-range') === `bytes 0-99/${size}`,
      `content-range ${first.headers.get('content-range')} != bytes 0-99/${size}`)
    assert(first.buf.length === 100, `expected 100 bytes, got ${first.buf.length}`)

    const suffix = await fetchFileRange(state.brokenJobId, { range: 'bytes=-10' })
    assert(suffix.status === 206, `bytes=-10 expected 206, got ${suffix.status}`)
    assert(suffix.headers.get('content-range') === `bytes ${size - 10}-${size - 1}/${size}`,
      `suffix content-range ${suffix.headers.get('content-range')}`)
    assert(suffix.buf.length === 10, `expected 10 bytes, got ${suffix.buf.length}`)

    const unsat = await fetchFileRange(state.brokenJobId, { range: `bytes=${size + 1000}-` })
    assert(unsat.status === 416, `unsatisfiable expected 416, got ${unsat.status}`)
    assert(unsat.headers.get('content-range') === `bytes */${size}`,
      `416 content-range ${unsat.headers.get('content-range')} != bytes */${size}`)
  })

  // 6. download attachment header
  await check('download (?download=1) sends Content-Disposition: attachment', async () => {
    const result = await fetchFileRange(state.brokenJobId, { download: true, range: 'bytes=0-99' })
    assert(result.status === 206, `expected 206 for ranged download, got ${result.status}`)
    const disposition = result.headers.get('content-disposition') ?? ''
    assert(/attachment/i.test(disposition), `missing attachment disposition: ${disposition}`)
    console.log(`      ${disposition}`)
  })

  // 7. video-only upload succeeds with no audio
  await check('video-only.mp4 completes with no audio stream', async () => {
    const upload = await uploadFile(fixture('video-only.mp4'), 'video-only.mp4')
    assert(upload.status === 201, `expected 201, got ${upload.status}: ${JSON.stringify(upload.body)}`)
    const jobId = upload.body.job.id
    state.videoOnlyJobId = jobId
    const job = await waitForTerminal(jobId, 120_000, 'video-only job to complete')
    assert(job.status === 'completed', `expected completed, got ${job.status} (error: ${job.error})`)
    assert(job.source?.audio === null, `source should have no audio, got ${JSON.stringify(job.source?.audio)}`)
    assert(job.output?.video, 'output should have a video stream')
    assert(job.output?.audio === null, `output should have no audio, got ${JSON.stringify(job.output?.audio)}`)
    near(job.output.durationSeconds, 12, 0.6, 'video-only output duration')
  })

  // 8. not-a-video fails cleanly with no output
  await check('not-a-video.mp4 fails with clean error and no output', async () => {
    const upload = await uploadFile(fixture('not-a-video.mp4'), 'not-a-video.mp4')
    assert(upload.status === 201, `expected 201, got ${upload.status}: ${JSON.stringify(upload.body)}`)
    const jobId = upload.body.job.id
    state.notVideoJobId = jobId
    const job = await waitForTerminal(jobId, 120_000, 'not-a-video job to fail')
    assert(job.status === 'failed', `expected failed, got ${job.status}`)
    assert(typeof job.error === 'string' && job.error.length > 0, 'expected a non-empty error message')
    assert(job.error.length < 300, `error too long (${job.error.length} chars)`)
    assert(!job.error.includes('/tmp'), `error leaks a temp path: ${job.error}`)
    assert(job.output === null, `output should be null, got ${JSON.stringify(job.output)}`)
    assert(job.outputBytes === null, `outputBytes should be null, got ${job.outputBytes}`)
    console.log(`      error: ${job.error}`)
  })

  // 9. invalid filename → 400/415
  await check('invalid filename (bad.txt) rejected 400/415', async () => {
    const result = await uploadFile(fixture('tiny-6s.mp4'), 'bad.txt')
    assert(result.status === 400 || result.status === 415,
      `expected 400/415, got ${result.status}: ${JSON.stringify(result.body)}`)
    assert(result.body?.error, `expected an error message, got ${JSON.stringify(result.body)}`)
  })

  // 10. invalid quality → 400
  await check('invalid quality (ultra) rejected 400', async () => {
    const result = await uploadFile(fixture('tiny-6s.mp4'), 'tiny-6s.mp4', 'ultra')
    assert(result.status === 400, `expected 400, got ${result.status}: ${JSON.stringify(result.body)}`)
    assert(result.body?.error, `expected an error message, got ${JSON.stringify(result.body)}`)
  })

  // 11. missing job → 404
  await check('GET /api/jobs/<missing> returns 404', async () => {
    const missingId = randomUUID()
    const result = await api(`/api/jobs/${missingId}`)
    assert(result.status === 404, `expected 404, got ${result.status}: ${JSON.stringify(result.body)}`)
  })

  // 12. delete terminal job
  await check('DELETE a completed job removes it (then 404)', async () => {
    const result = await api(`/api/jobs/${state.videoOnlyJobId}`, { method: 'DELETE' })
    assert(result.status === 200, `expected 200, got ${result.status}: ${JSON.stringify(result.body)}`)
    assert(result.body?.removed === true, `removed should be true, got ${JSON.stringify(result.body)}`)
    assert(typeof result.body?.freedBytes === 'number', 'freedBytes missing')
    const after = await api(`/api/jobs/${state.videoOnlyJobId}`)
    assert(after.status === 404, `deleted job should 404, got ${after.status}`)
    console.log(`      freed ${result.body.freedBytes} bytes`)
  })

  // 13. cancel + retry (best-effort: skip if the tiny job already finished)
  await check('cancel a queued job then retry it to completion', async () => {
    const upload = await uploadFile(fixture('tiny-6s.mp4'), 'tiny-6s.mp4')
    assert(upload.status === 201, `expected 201, got ${upload.status}: ${JSON.stringify(upload.body)}`)
    const jobId = upload.body.job.id
    state.retryJobId = jobId

    const cancel = await api(`/api/jobs/${jobId}/cancel`, { method: 'POST' })
    if (cancel.status === 409) {
      console.log(`      cancel raced to completion (409) — waiting for it to finish instead`)
      const done = await waitForTerminal(jobId, 120_000, 'tiny job after cancel race')
      assert(done.status === 'completed', `expected completed, got ${done.status}`)
      return
    }
    assert(cancel.status === 200, `cancel expected 200, got ${cancel.status}: ${JSON.stringify(cancel.body)}`)
    assert(cancel.body?.job?.status === 'cancelled', `cancel job status should be cancelled, got ${JSON.stringify(cancel.body?.job?.status)}`)

    const retry = await api(`/api/jobs/${jobId}/retry`, { method: 'POST' })
    assert(retry.status === 200, `retry expected 200, got ${retry.status}: ${JSON.stringify(retry.body)}`)
    assert(retry.body?.job?.status === 'queued', `retry job status should be queued, got ${JSON.stringify(retry.body?.job?.status)}`)

    const done = await waitForTerminal(jobId, 120_000, 'retried tiny job to complete')
    assert(done.status === 'completed', `retried job expected completed, got ${done.status} (error: ${done.error})`)
    near(done.output?.durationSeconds, 6, 0.5, 'retried output duration')
  })

  // 14. cleanup removes only terminal jobs
  await check('cleanup removes terminal jobs and keeps active/queued jobs', async () => {
    const before = await getJobs()
    const terminalBefore = new Set(
      before.jobs.filter((job) => isTerminal(job.status)).map((job) => job.id),
    )
    assert(terminalBefore.size >= 2, `expected >= 2 terminal jobs before cleanup, got ${terminalBefore.size}`)

    // Queue a couple of tiny jobs so there is active/queued work to protect.
    const queued = []
    for (let i = 0; i < 2; i++) {
      const upload = await uploadFile(fixture('tiny-6s.mp4'), `keep-${i}.mp4`)
      assert(upload.status === 201, `expected 201, got ${upload.status}`)
      queued.push(upload.body.job.id)
    }

    const result = await api('/api/cleanup', { method: 'POST' })
    assert(result.status === 200, `cleanup expected 200, got ${result.status}: ${JSON.stringify(result.body)}`)
    assert(result.body?.removed >= terminalBefore.size,
      `cleanup removed ${result.body?.removed}, expected >= ${terminalBefore.size}`)
    assert(result.body?.keptActive >= 1, `keptActive should be >= 1, got ${result.body?.keptActive}`)

    const after = await getJobs()
    const afterIds = new Set(after.jobs.map((job) => job.id))
    for (const id of terminalBefore) {
      assert(!afterIds.has(id), `terminal job ${id} was not removed by cleanup`)
    }
    for (const id of queued) {
      const job = after.jobs.find((j) => j.id === id)
      assert(job, `kept job ${id} missing after cleanup`)
      assert(!isTerminal(job.status), `kept job ${id} should be non-terminal, got ${job.status}`)
    }
    console.log(`      removed ${result.body.removed}, kept ${result.body.keptActive} active/queued, freed ${result.body.freedBytes} bytes`)

    // Let the kept jobs finish so we leave a tidy, terminal-only store.
    for (const id of queued) {
      await waitForTerminal(id, 120_000, 'kept tiny job to finish')
    }
  })

  // --- summary ---
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  if (failed.length) {
    console.log('FAILED:')
    for (const f of failed) console.log(`  - ${f.name}`)
    process.exitCode = 1
  } else {
    console.log('All checks passed.')
  }
}

main().catch((error) => {
  console.error(`\nFatal: ${error.message}`)
  process.exitCode = 1
})
