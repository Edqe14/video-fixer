import type { QualityPreset } from './media'

export type JobStatus =
  | 'queued'
  | 'probing'
  | 'processing'
  | 'finalizing'
  | 'completed'
  | 'failed'
  | 'cancelled'

export const ACTIVE_JOB_STATUSES: ReadonlyArray<JobStatus> = [
  'probing',
  'processing',
  'finalizing',
]

export const TERMINAL_JOB_STATUSES: ReadonlyArray<JobStatus> = [
  'completed',
  'failed',
  'cancelled',
]

export function isActiveStatus(status: JobStatus): boolean {
  return ACTIVE_JOB_STATUSES.includes(status)
}

export function isTerminalStatus(status: JobStatus): boolean {
  return TERMINAL_JOB_STATUSES.includes(status)
}

export interface VideoStreamInfo {
  codec: string | null
  width: number | null
  height: number | null
  fps: number | null
  durationSeconds: number | null
  /** Frame count advertised by the container, used to spot missing/corrupt frames. */
  frameCount: number | null
}

export interface AudioStreamInfo {
  codec: string | null
  channels: number | null
  sampleRate: number | null
  durationSeconds: number | null
  /** Audio packet count advertised by the container, when available. */
  frameCount: number | null
}

/** Normalized subset of ffprobe output. */
export interface MediaInfo {
  container: string | null
  formatLongName: string | null
  /** Duration reported by the container header. May be wrong for broken files. */
  durationSeconds: number | null
  sizeBytes: number
  bitRate: number | null
  video: VideoStreamInfo | null
  audio: AudioStreamInfo | null
}

/**
 * Duration proof for one source file.
 * - reportedSeconds: what the container header claims.
 * - scannedSeconds: where the actual packets end, measured by ffprobe.
 * - effectiveSeconds: the best available real content length, used as the progress denominator.
 */
export interface DurationEvidence {
  reportedSeconds: number | null
  scannedSeconds: number | null
  effectiveSeconds: number | null
  broken: boolean
}

export interface JobProgress {
  /** 0-100 while encoding; null when indeterminate or idle. */
  percent: number | null
  processedSeconds: number | null
  /** Encoding speed as a multiple of realtime (e.g. 1.8 means 1.8x). */
  speed: number | null
  fps: number | null
  etaSeconds: number | null
}

export interface Job {
  id: string
  /** Human-friendly ticket number, monotonic across the life of the storage directory. */
  sequence: number
  /** Original display filename, cleaned of path separators. */
  filename: string
  quality: QualityPreset
  status: JobStatus
  createdAt: string
  /** Time the job last entered the queue; FIFO order uses this. */
  queuedAt: string
  startedAt: string | null
  finishedAt: string | null
  /** User-facing failure text. Null unless status is failed. */
  error: string | null
  sourceBytes: number
  outputBytes: number | null
  source: MediaInfo | null
  output: MediaInfo | null
  evidence: DurationEvidence | null
  progress: JobProgress
  /** 1-based position among queued jobs, 1 = next up. Null for active and terminal jobs. */
  queuePosition: number | null
}

export interface QueueSummary {
  activeJobId: string | null
  activeCount: number
  queuedCount: number
  totalCount: number
  completedCount: number
  failedCount: number
  cancelledCount: number
  concurrency: number
}

export interface JobsResponse {
  jobs: Job[]
  queue: QueueSummary
  /** Increments whenever any job state or file changes. */
  revision: number
  serverTime: string
}

export interface JobResponse {
  job: Job
}

export interface CleanupResponse {
  removed: number
  freedBytes: number
  keptActive: number
}

export interface DeleteJobResponse {
  removed: boolean
  freedBytes: number
}

export interface ToolInfo {
  available: boolean
  version: string | null
  /** Command or path used to invoke the binary. */
  path: string
  error: string | null
}

export interface StorageInfo {
  /** Bytes currently held under the project storage directory. */
  usedBytes: number
  freeBytes: number | null
  totalBytes: number | null
  /** Path relative to the project, e.g. "storage". */
  directory: string
}

export interface SystemInfo {
  ffmpeg: ToolInfo
  ffprobe: ToolInfo
  /** True only when both tools are usable. */
  toolsReady: boolean
  storage: StorageInfo
  queue: {
    activeJobId: string | null
    concurrency: number
  }
  limits: {
    maxUploadBytes: number
    allowedExtensions: string[]
  }
  uptimeSeconds: number
}

export interface ApiErrorBody {
  error: string
  code?: string
}
