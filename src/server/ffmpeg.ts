import { spawn, type ChildProcess } from 'node:child_process'
import { open, stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { QUALITY_PRESETS, type QualityPreset } from '../lib/media.ts'
import type { JobProgress, MediaInfo, ToolInfo } from '../lib/types.ts'
import { ffmpegPath, ffprobePath } from './config.ts'

/** Failure whose message is safe to show to the user. */
export class JobFailure extends Error {}
export class CancelledError extends Error {}

const UNREADABLE = 'Could not read this file as video. It may be corrupt, incomplete, or not a video.'
// Uploaded files are untrusted: a playlist disguised as video must not reach the network.
const INPUT_GUARD = ['-protocol_whitelist', 'file']

// A dev server that exits mid-encode must not leave ffmpeg running against the storage directory.
// Kept on globalThis so module reloads do not stack exit listeners.
const globals = globalThis as typeof globalThis & { __videoFixerChildren?: Set<ChildProcess> }
if (!globals.__videoFixerChildren) {
  const spawned = (globals.__videoFixerChildren = new Set<ChildProcess>())
  process.on('exit', () => {
    for (const child of spawned) child.kill('SIGKILL')
  })
}
const children = globals.__videoFixerChildren

/** Spawns a binary, streams stdout line by line, keeps a stderr tail, and dies on abort. */
function run(
  bin: string,
  args: Array<string>,
  onLine: (line: string) => void,
  signal?: AbortSignal,
): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError())
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    children.add(child)
    let stderr = ''
    let spawnError: Error | null = null
    let killTimer: NodeJS.Timeout | undefined
    const abort = () => {
      child.kill('SIGTERM')
      killTimer = setTimeout(() => child.kill('SIGKILL'), 2000)
    }
    signal?.addEventListener('abort', abort, { once: true })
    createInterface({ input: child.stdout }).on('line', onLine)
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-16_384)
    })
    child.on('error', (error) => {
      spawnError = error
    })
    child.on('close', (code) => {
      children.delete(child)
      clearTimeout(killTimer)
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) reject(new CancelledError())
      else if (spawnError) reject(spawnError)
      else resolve({ code, stderr })
    })
  })
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

function missingTool(name: 'ffmpeg' | 'ffprobe', bin: string): string {
  return `${name} not found (tried "${bin}"). Install ffmpeg or set ${name.toUpperCase()}_PATH.`
}

const toolCache = new Map<string, { at: number; info: ToolInfo }>()

export async function checkTool(name: 'ffmpeg' | 'ffprobe'): Promise<ToolInfo> {
  const bin = name === 'ffmpeg' ? ffmpegPath : ffprobePath
  const cached = toolCache.get(name)
  if (cached && Date.now() - cached.at < 10_000) return cached.info
  let info: ToolInfo
  try {
    let firstLine = ''
    const { code } = await run(bin, ['-version'], (line) => (firstLine ||= line), AbortSignal.timeout(5000))
    info =
      code === 0
        ? { available: true, version: firstLine, path: bin, error: null }
        : { available: false, version: null, path: bin, error: `${name} -version exited with code ${code}.` }
  } catch (error) {
    const message = isMissing(error) ? missingTool(name, bin) : `${name} could not be started (${bin}).`
    info = { available: false, version: null, path: bin, error: message }
  }
  toolCache.set(name, { at: Date.now(), info })
  return info
}

const positive = (value: unknown): number | null => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

const frameRate = (value: unknown): number | null => {
  const [num, den = '1'] = String(value ?? '').split('/')
  return positive(Number(num) / Number(den))
}

export async function probeMedia(filePath: string, signal?: AbortSignal): Promise<MediaInfo> {
  const lines: Array<string> = []
  let data: any
  try {
    const { code, stderr } = await run(
      ffprobePath,
      ['-v', 'error', ...INPUT_GUARD, '-print_format', 'json', '-show_format', '-show_streams', filePath],
      (line) => lines.push(line),
      signal,
    )
    if (code !== 0) {
      console.error(`[video-fixer] ffprobe exited ${code}: ${stderr}`)
      throw new JobFailure(UNREADABLE)
    }
    data = JSON.parse(lines.join('\n'))
  } catch (error) {
    if (error instanceof CancelledError || error instanceof JobFailure) throw error
    if (isMissing(error)) throw new JobFailure(missingTool('ffprobe', ffprobePath))
    throw new JobFailure(UNREADABLE)
  }

  const streams: Array<any> = Array.isArray(data.streams) ? data.streams : []
  const video = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1)
  const audio = streams.find((s) => s.codec_type === 'audio')
  const format = data.format ?? {}

  return {
    container: format.format_name ?? null,
    formatLongName: format.format_long_name ?? null,
    durationSeconds: positive(format.duration) ?? positive(video?.duration) ?? positive(audio?.duration),
    sizeBytes: positive(format.size) ?? (await stat(filePath)).size,
    bitRate: positive(format.bit_rate),
    video: video
      ? {
          codec: video.codec_name ?? null,
          width: positive(video.width),
          height: positive(video.height),
          fps: frameRate(video.avg_frame_rate) ?? frameRate(video.r_frame_rate),
          durationSeconds: positive(video.duration),
          frameCount: positive(video.nb_frames),
        }
      : null,
    audio: audio
      ? {
          codec: audio.codec_name ?? null,
          channels: positive(audio.channels),
          sampleRate: positive(audio.sample_rate),
          durationSeconds: positive(audio.duration),
          frameCount: positive(audio.nb_frames),
        }
      : null,
  }
}

export interface ZeroRun {
  start: number
  length: number
}

const ZERO_SCAN_CHUNK = 1024 * 1024
/** Consecutive zero bytes needed before we call a file physically damaged. Real compressed media never has this. */
export const ZERO_RUN_MIN_BYTES = 2 * 1024 * 1024

/**
 * Finds a large solid block of NUL bytes, in any format. A download that was
 * zero-filled mid-transfer still has valid container metadata and timestamps,
 * so the only reliable signal is the file payload itself.
 */
export async function findSignificantZeroRun(
  filePath: string,
  signal?: AbortSignal,
): Promise<ZeroRun | null> {
  const handle = await open(filePath, 'r')
  try {
    const { size } = await handle.stat()
    if (size < ZERO_RUN_MIN_BYTES) return null
    const zeros = Buffer.alloc(ZERO_SCAN_CHUNK)
    const buffer = Buffer.allocUnsafe(ZERO_SCAN_CHUNK)
    let bestStart = -1
    let bestEnd = -1
    let runStart = -1
    let runEnd = -1
    let position = 0
    while (position < size) {
      if (signal?.aborted) throw new CancelledError()
      const { bytesRead } = await handle.read(buffer, 0, ZERO_SCAN_CHUNK, position)
      if (bytesRead === 0) break
      if (buffer.compare(zeros, 0, bytesRead, 0, bytesRead) === 0) {
        if (runStart < 0) runStart = position
        runEnd = position + bytesRead
      } else if (runStart >= 0) {
        if (bestStart < 0 || runEnd - runStart > bestEnd - bestStart) {
          bestStart = runStart
          bestEnd = runEnd
        }
        runStart = -1
        runEnd = -1
      }
      position += bytesRead
    }
    if (runStart >= 0 && (bestStart < 0 || runEnd - runStart > bestEnd - bestStart)) {
      bestStart = runStart
      bestEnd = runEnd
    }
    if (bestStart < 0) return null

    // Any run of at least two chunks contains a whole aligned chunk; widen that
    // core in 64 KiB steps so the reported boundaries are exact.
    const edge = Buffer.allocUnsafe(64 * 1024)
    const trailingZeros = (length: number) => {
      let index = length - 1
      while (index >= 0 && edge[index] === 0) index -= 1
      return length - 1 - index
    }
    const leadingZeros = (length: number) => {
      let index = 0
      while (index < length && edge[index] === 0) index += 1
      return index
    }
    let start = bestStart
    while (start > 0) {
      if (signal?.aborted) throw new CancelledError()
      const length = Math.min(edge.length, start)
      const { bytesRead } = await handle.read(edge, 0, length, start - length)
      if (bytesRead !== length) break
      const trailing = trailingZeros(bytesRead)
      start -= trailing
      if (trailing < bytesRead) break
    }
    let end = bestEnd
    while (end < size) {
      if (signal?.aborted) throw new CancelledError()
      const length = Math.min(edge.length, size - end)
      const { bytesRead } = await handle.read(edge, 0, length, end)
      if (bytesRead !== length) break
      const leading = leadingZeros(bytesRead)
      end += leading
      if (leading < bytesRead) break
    }
    return end - start >= ZERO_RUN_MIN_BYTES ? { start, length: end - start } : null
  } finally {
    await handle.close()
  }
}

/** Where the video packets really end. Null when it cannot be measured. */
export async function scanContentDuration(filePath: string, signal?: AbortSignal): Promise<number | null> {
  let end = 0
  try {
    const { code } = await run(
      ffprobePath,
      // V:0 = first video stream that is not cover art.
      ['-v', 'error', ...INPUT_GUARD, '-select_streams', 'V:0', '-show_entries', 'packet=pts_time,duration_time', '-of', 'csv=p=0', filePath],
      (line) => {
        const [ptsText, durationText] = line.split(',')
        const pts = Number.parseFloat(ptsText ?? '')
        if (!(pts >= 0) || !Number.isFinite(pts)) return
        end = Math.max(end, pts + (positive(durationText) ?? 0))
      },
      signal,
    )
    if (code !== 0) return null
  } catch (error) {
    if (error instanceof CancelledError) throw error
    console.error('[video-fixer] packet scan failed', error)
    return null
  }
  return end > 0 ? end : null
}

function progressFrom(fields: Record<string, string>, total: number | null): JobProgress {
  let processed = Number(fields.out_time_us) / 1e6
  if (!Number.isFinite(processed)) processed = Number(fields.out_time_ms) / 1e6
  if (!Number.isFinite(processed)) {
    const [h, m, s] = (fields.out_time ?? '').split(':').map(Number)
    processed = h! * 3600 + m! * 60 + s!
  }
  processed = Number.isFinite(processed) ? Math.max(0, processed) : 0
  const speed = positive(Number.parseFloat(fields.speed ?? ''))
  return {
    percent: total ? Math.min(99, Math.max(0, Math.floor((processed / total) * 100))) : null,
    processedSeconds: processed,
    speed,
    fps: positive(fields.fps),
    etaSeconds: speed && total ? Math.max(0, (total - processed) / speed) : null,
  }
}

export async function recode(options: {
  input: string
  output: string
  quality: QualityPreset
  hasAudio: boolean
  totalSeconds: number | null
  onProgress: (progress: JobProgress) => void
  signal: AbortSignal
}): Promise<{ encodedVideoFrames: number | null }> {
  const preset = QUALITY_PRESETS[options.quality]
  const args = [
    '-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats',
    '-fflags', '+genpts', '-err_detect', 'ignore_err', ...INPUT_GUARD, '-i', options.input,
    '-map', '0:V:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn',
    // libx264 + yuv420p refuses odd widths or heights.
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-c:v', 'libx264', '-preset', preset.videoPreset, '-crf', String(preset.crf), '-pix_fmt', 'yuv420p',
    ...(options.hasAudio ? ['-c:a', 'aac', '-b:a', '192k'] : []),
    '-movflags', '+faststart', '-avoid_negative_ts', 'make_zero', '-max_muxing_queue_size', '4096',
    '-f', 'mp4', options.output,
  ]

  let fields: Record<string, string> = {}
  let encodedVideoFrames: number | null = null
  let result: { code: number | null; stderr: string }
  try {
    result = await run(
      ffmpegPath,
      args,
      (line) => {
        const equals = line.indexOf('=')
        if (equals < 0) return
        const key = line.slice(0, equals)
        fields[key] = line.slice(equals + 1).trim()
        if (key !== 'progress') return
        const frames = positive(fields.frame)
        if (frames !== null) encodedVideoFrames = frames
        options.onProgress(progressFrom(fields, options.totalSeconds))
        fields = {}
      },
      options.signal,
    )
  } catch (error) {
    if (isMissing(error)) throw new JobFailure(missingTool('ffmpeg', ffmpegPath))
    throw error
  }

  if (result.code !== 0) {
    console.error(`[video-fixer] ffmpeg exited ${result.code}: ${result.stderr}`)
    const detail = result.stderr
      .split('\n')
      .map((line) => line.replace(/^\[[^\]]*\]\s*/, '').trim())
      .filter((line) => line && line !== 'Conversion failed!')
      .slice(-2)
      .join(' ')
    throw new JobFailure(`ffmpeg could not recode this file: ${detail || `exit code ${result.code}`}`)
  }
  return { encodedVideoFrames }
}
