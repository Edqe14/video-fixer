import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { DEFAULT_QUALITY, isQualityPreset, isSupportedVideoFilename, type QualityPreset } from '../lib/media.ts'
import {
  isActiveStatus,
  isTerminalStatus,
  type CleanupResponse,
  type DeleteJobResponse,
  type DurationEvidence,
  type Job,
  type JobProgress,
  type JobStatus,
  type JobsResponse,
} from '../lib/types.ts'
import { jobsFile, outputDir, outputPath, sourcePath, storageDir, tmpDir, uploadDir } from './config.ts'
import {
  JobFailure,
  findSignificantZeroRun,
  probeMedia,
  recode,
  scanContentDuration,
} from './ffmpeg.ts'

export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

// Not instanceof: the queue on globalThis outlives module reloads and throws the previous ApiError class.
export const isApiError = (error: unknown): error is ApiError => (error as Error | null)?.name === 'ApiError'

const RESTART_ERROR = 'Interrupted by server restart. Retry to run it again.'
const STATUSES: ReadonlyArray<JobStatus> = [
  'queued', 'probing', 'processing', 'finalizing', 'completed', 'failed', 'cancelled',
]
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const idleProgress = (): JobProgress => ({
  percent: null,
  processedSeconds: null,
  speed: null,
  fps: null,
  etaSeconds: null,
})

const now = () => new Date().toISOString()

export function directoryBytes(dir: string): number {
  let total = 0
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name)
    if (entry.isDirectory()) total += directoryBytes(entryPath)
    else {
      try {
        total += statSync(entryPath).size
      } catch {
        // Vanished between listing and stat.
      }
    }
  }
  return total
}

const remove = (target: string) => rmSync(target, { recursive: true, force: true })

export function buildEvidence(reported: number | null, scanned: number | null): DurationEvidence {
  const gap = reported !== null && scanned !== null ? Math.abs(scanned - reported) : 0
  return {
    reportedSeconds: reported,
    scannedSeconds: scanned,
    effectiveSeconds: scanned ?? reported,
    broken: reported === null || (gap > 1 && gap / Math.max(scanned!, reported) > 0.02),
  }
}

const REUPLOAD_HINT =
  'Download or copy the original again; recoding cannot recreate missing data.'
const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`
const frameCount = (value: number) => value.toLocaleString('en-US')

function zeroFilledSourceMessage(start: number, length: number): string {
  return `This file is damaged, not just badly timed: ${megabytes(length)} of its data (from ${megabytes(start)} to ${megabytes(start + length)}) is a solid block of zeros. ${REUPLOAD_HINT}`
}

/**
 * A recode can finish with exit code 0 even when the demuxer had to throw away
 * damaged frames, leaving a file whose timestamps look right but whose picture
 * and sound stop. Compare what came out with what the source claimed to hold.
 */
function missingFramesMessage(
  source: Job['source'],
  output: Job['output'],
  encodedVideoFrames: number | null,
): string | null {
  const tracks = [
    {
      label: 'video',
      expected: source?.video?.frameCount ?? null,
      actual: output?.video?.frameCount ?? encodedVideoFrames,
    },
    {
      label: 'audio',
      expected: source?.audio?.frameCount ?? null,
      actual: output?.audio?.frameCount ?? null,
    },
  ]
  for (const { label, expected, actual } of tracks) {
    if (expected === null || actual === null) continue
    const missing = expected - actual
    // VFR rounding can move a handful of frames; losing a fifth of a track means damage.
    if (missing > 30 && missing > expected * 0.2) {
      return `Only ${frameCount(actual)} of ${frameCount(expected)} ${label} frames could be decoded; the rest are missing or corrupt in the source. ${REUPLOAD_HINT}`
    }
  }
  return null
}

/** Rebuilds a persisted record; returns null if it cannot be trusted. */
function normalizeJob(raw: any): Job | null {
  if (!raw || typeof raw !== 'object' || !UUID.test(raw.id)) return null
  if (typeof raw.filename !== 'string' || !isSupportedVideoFilename(raw.filename)) return null
  const text = (value: unknown) => (typeof value === 'string' ? value : null)
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
  const object = (value: unknown) => (value && typeof value === 'object' ? value : null)
  const createdAt = text(raw.createdAt) ?? now()
  return {
    id: raw.id,
    sequence: number(raw.sequence) ?? 0,
    filename: raw.filename,
    quality: isQualityPreset(raw.quality) ? raw.quality : DEFAULT_QUALITY,
    status: STATUSES.includes(raw.status) ? raw.status : 'failed',
    createdAt,
    queuedAt: text(raw.queuedAt) ?? createdAt,
    startedAt: text(raw.startedAt),
    finishedAt: text(raw.finishedAt),
    error: text(raw.error),
    sourceBytes: number(raw.sourceBytes) ?? 0,
    outputBytes: number(raw.outputBytes),
    source: object(raw.source) as Job['source'],
    output: object(raw.output) as Job['output'],
    evidence: object(raw.evidence) as Job['evidence'],
    progress: { ...idleProgress(), ...(object(raw.progress) as Partial<JobProgress> | null) },
    queuePosition: null,
  }
}

const byQueue = (a: Job, b: Job) => a.queuedAt.localeCompare(b.queuedAt) || a.sequence - b.sequence

class JobQueue {
  private jobs: Array<Job> = []
  private nextSequence = 1
  private revision = 0
  private draining = false
  private lastPersist = 0
  private active: { id: string; controller: AbortController; done: Promise<void> } | null = null

  constructor() {
    mkdirSync(storageDir, { recursive: true })
    remove(tmpDir)
    mkdirSync(tmpDir, { recursive: true })
    this.load()
    this.schedule()
  }

  private load() {
    let text: string
    try {
      text = readFileSync(jobsFile, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return
    }
    try {
      const data = JSON.parse(text)
      if (!Array.isArray(data.jobs)) throw new Error('jobs is not an array')
      this.jobs = data.jobs.map(normalizeJob).filter((job: Job | null) => job !== null)
      if (this.jobs.length !== data.jobs.length) {
        const backup = `${jobsFile}.corrupt-${Date.now()}`
        copyFileSync(jobsFile, backup)
        console.warn(`[video-fixer] dropped unreadable job records. Kept a copy at ${backup}`)
      }
      this.revision = Number(data.revision) || 0
      this.nextSequence = Math.max(Number(data.nextSequence) || 1, ...this.jobs.map((job) => job.sequence + 1))
    } catch (error) {
      const backup = `${jobsFile}.corrupt-${Date.now()}`
      renameSync(jobsFile, backup)
      console.warn(`[video-fixer] jobs.json is unreadable; starting clean. Kept a copy at ${backup}`, error)
      return
    }
    const interrupted = this.jobs.filter((job) => isActiveStatus(job.status))
    for (const job of interrupted) {
      remove(outputDir(job.id))
      this.finish(job, 'failed', RESTART_ERROR)
    }
    if (interrupted.length > 0) this.commit()
  }

  private persist() {
    this.lastPersist = Date.now()
    try {
      const temporary = `${jobsFile}.tmp`
      const jobs = this.jobs.map((job) => ({ ...job, queuePosition: null }))
      writeFileSync(
        temporary,
        JSON.stringify({ version: 1, nextSequence: this.nextSequence, revision: this.revision, jobs }),
      )
      renameSync(temporary, jobsFile)
    } catch (error) {
      // Memory stays authoritative; the next transition writes again.
      console.error('[video-fixer] could not write jobs.json', error)
    }
  }

  private commit() {
    this.revision += 1
    this.persist()
  }

  private finish(job: Job, status: 'failed' | 'cancelled', error: string | null) {
    job.status = status
    job.error = error
    job.finishedAt = now()
    job.progress = idleProgress()
  }

  private schedule() {
    setImmediate(() => void this.drain())
  }

  private async drain() {
    if (this.draining) return
    this.draining = true
    try {
      for (;;) {
        const job = this.jobs.filter((item) => item.status === 'queued').sort(byQueue)[0]
        if (!job) break
        const controller = new AbortController()
        const done = this.process(job, controller.signal).finally(() => {
          this.active = null
        })
        this.active = { id: job.id, controller, done }
        await done
      }
    } finally {
      this.draining = false
    }
  }

  private async process(job: Job, signal: AbortSignal) {
    // Leaves 'queued' before the first await so drain can never pick this job twice.
    job.status = 'probing'
    job.startedAt = now()
    job.error = null
    job.progress = idleProgress()
    this.commit()

    const input = sourcePath(job)
    const output = outputPath(job)
    const partial = `${output}.part.mp4`
    try {
      const source = await probeMedia(input, signal)
      job.source = source
      if (!source.video) throw new JobFailure('No video stream found in this file.')
      const evidence = buildEvidence(source.durationSeconds, await scanContentDuration(input, signal))
      job.evidence = evidence
      const zeroRun = await findSignificantZeroRun(input, signal)
      if (zeroRun) throw new JobFailure(zeroFilledSourceMessage(zeroRun.start, zeroRun.length))

      signal.throwIfAborted()
      job.status = 'processing'
      const total = evidence.effectiveSeconds
      job.progress = { ...idleProgress(), percent: total ? 0 : null, processedSeconds: 0 }
      this.commit()

      remove(outputDir(job.id))
      mkdirSync(outputDir(job.id), { recursive: true })
      const { encodedVideoFrames } = await recode({
        input,
        output: partial,
        quality: job.quality,
        hasAudio: source.audio !== null,
        totalSeconds: total,
        signal,
        onProgress: (progress) => {
          if (signal.aborted) return
          job.progress = progress
          this.revision += 1
          if (Date.now() - this.lastPersist >= 500) this.persist()
        },
      })
      renameSync(partial, output)

      job.status = 'finalizing'
      job.progress = { ...idleProgress(), percent: 99, processedSeconds: job.progress.processedSeconds }
      this.commit()

      const result = await probeMedia(output, signal)
      if (!result.video || !result.durationSeconds) {
        throw new JobFailure('The recoded file did not pass verification (no playable video).')
      }
      const missingFrames = missingFramesMessage(job.source, result, encodedVideoFrames)
      if (missingFrames) throw new JobFailure(missingFrames)
      const outputBytes = statSync(output).size
      // No await past this check, so a cancel cannot slip in between it and 'completed'.
      signal.throwIfAborted()
      job.output = result
      job.outputBytes = outputBytes
      job.status = 'completed'
      job.finishedAt = now()
      job.progress = { ...idleProgress(), percent: 100, processedSeconds: result.durationSeconds }
      this.commit()
    } catch (error) {
      try {
        remove(outputDir(job.id))
      } catch (removeError) {
        console.error('[video-fixer] could not remove partial output', removeError)
      }
      if (signal.aborted) this.finish(job, 'cancelled', null)
      else {
        console.error(`[video-fixer] job #${job.sequence} failed`, error)
        const message =
          error instanceof JobFailure
            ? error.message
            : (error as NodeJS.ErrnoException).code === 'ENOSPC'
              ? 'Not enough disk space to write the fixed file.'
              : 'Something went wrong while processing this file.'
        const clean = message.split(input).join('the source file').split(partial).join('the output file')
        this.finish(job, 'failed', clean.split(storageDir).join('storage').slice(0, 300))
      }
      this.commit()
    }
  }

  private find(id: string): Job {
    const job = this.jobs.find((item) => item.id === id)
    if (!job) throw new ApiError(404, 'NOT_FOUND', 'Job not found.')
    return job
  }

  /** Display order plus queue positions. */
  private ordered(): Array<Job> {
    const active = this.jobs.filter((job) => isActiveStatus(job.status))
    const queued = this.jobs.filter((job) => job.status === 'queued').sort(byQueue)
    const terminal = this.jobs
      .filter((job) => isTerminalStatus(job.status))
      .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? '') || b.sequence - a.sequence)
    return [
      ...active.map((job) => ({ ...job, queuePosition: null })),
      ...queued.map((job, index) => ({ ...job, queuePosition: index + 1 })),
      ...terminal.map((job) => ({ ...job, queuePosition: null })),
    ]
  }

  get activeJobId(): string | null {
    return this.active?.id ?? null
  }

  list(): JobsResponse {
    const jobs = this.ordered()
    const count = (status: JobStatus) => jobs.filter((job) => job.status === status).length
    return {
      jobs,
      queue: {
        activeJobId: this.activeJobId,
        activeCount: jobs.filter((job) => isActiveStatus(job.status)).length,
        queuedCount: count('queued'),
        totalCount: jobs.length,
        completedCount: count('completed'),
        failedCount: count('failed'),
        cancelledCount: count('cancelled'),
        concurrency: 1,
      },
      revision: this.revision,
      serverTime: now(),
    }
  }

  get(id: string): Job {
    this.find(id)
    return this.ordered().find((job) => job.id === id)!
  }

  /** Takes ownership of an uploaded temp file. */
  enqueue(input: { id: string; filename: string; quality: QualityPreset; tmpPath: string; bytes: number }): Job {
    const createdAt = now()
    const job: Job = {
      id: input.id,
      sequence: this.nextSequence,
      filename: input.filename,
      quality: input.quality,
      status: 'queued',
      createdAt,
      queuedAt: createdAt,
      startedAt: null,
      finishedAt: null,
      error: null,
      sourceBytes: input.bytes,
      outputBytes: null,
      source: null,
      output: null,
      evidence: null,
      progress: idleProgress(),
      queuePosition: null,
    }
    mkdirSync(uploadDir(job.id), { recursive: true })
    renameSync(input.tmpPath, sourcePath(job))
    this.nextSequence += 1
    this.jobs.push(job)
    this.commit()
    this.schedule()
    return this.get(job.id)
  }

  async cancel(id: string): Promise<Job> {
    const job = this.find(id)
    if (isTerminalStatus(job.status)) throw new ApiError(409, 'JOB_FINISHED', 'Job is already finished.')
    if (this.active?.id === id) {
      const { controller, done } = this.active
      controller.abort()
      await done
    } else {
      this.finish(job, 'cancelled', null)
      this.commit()
    }
    return this.get(id)
  }

  retry(id: string): Job {
    const job = this.find(id)
    if (job.status !== 'failed' && job.status !== 'cancelled') {
      throw new ApiError(409, 'NOT_RETRYABLE', 'Only failed or cancelled jobs can be retried.')
    }
    if (!existsSync(sourcePath(job))) {
      throw new ApiError(409, 'SOURCE_MISSING', 'The original file is no longer available. Upload it again.')
    }
    Object.assign(job, {
      status: 'queued',
      queuedAt: now(),
      startedAt: null,
      finishedAt: null,
      error: null,
      source: null,
      output: null,
      outputBytes: null,
      evidence: null,
      progress: idleProgress(),
    } satisfies Partial<Job>)
    this.commit()
    this.schedule()
    return this.get(id)
  }

  private purge(job: Job): number {
    const directories = [uploadDir(job.id), outputDir(job.id)]
    const bytes = directories.reduce((sum, dir) => sum + directoryBytes(dir), 0)
    directories.forEach(remove)
    this.jobs.splice(this.jobs.indexOf(job), 1)
    return bytes
  }

  delete(id: string): DeleteJobResponse {
    const job = this.find(id)
    if (!isTerminalStatus(job.status)) {
      throw new ApiError(409, 'JOB_NOT_FINISHED', 'Cancel the job before deleting it.')
    }
    const freedBytes = this.purge(job)
    this.commit()
    return { removed: true, freedBytes }
  }

  cleanup(): CleanupResponse {
    let removed = 0
    let freedBytes = 0
    for (const job of this.jobs.filter((item) => isTerminalStatus(item.status))) {
      try {
        freedBytes += this.purge(job)
        removed += 1
      } catch (error) {
        console.error(`[video-fixer] could not delete job #${job.sequence}`, error)
      }
    }
    this.commit()
    return { removed, freedBytes, keptActive: this.jobs.filter((job) => !isTerminalStatus(job.status)).length }
  }
}

export type { JobQueue }

// On globalThis so Vite SSR reloads cannot start a second worker.
const globals = globalThis as typeof globalThis & { __videoFixerQueue?: JobQueue }

export function getQueue(): JobQueue {
  return (globals.__videoFixerQueue ??= new JobQueue())
}
