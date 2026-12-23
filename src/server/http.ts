import { randomUUID } from 'node:crypto'
import { closeSync, createReadStream, createWriteStream, fstatSync, mkdirSync, openSync, rmSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import {
  ALLOWED_EXTENSIONS,
  MAX_FILENAME_LENGTH,
  buildOutputBaseName,
  isQualityPreset,
  isSupportedVideoFilename,
} from '../lib/media.ts'
import { formatBytes } from '../lib/format.ts'
import type { ApiErrorBody, Job, SystemInfo } from '../lib/types.ts'
import { maxUploadBytes, outputPath, storageDir, tmpDir } from './config.ts'
import { checkTool } from './ffmpeg.ts'
import { ApiError, directoryBytes, getQueue, isApiError } from './queue.ts'

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

/** Wraps a route handler: typed errors become JSON, everything else a safe 500. */
export async function handle(request: Request, action: () => Response | Promise<Response>): Promise<Response> {
  try {
    // No auth, so another website must not be able to drive this local server from the user's browser.
    const site = request.headers.get('sec-fetch-site')
    if (!['GET', 'HEAD'].includes(request.method) && (site === 'cross-site' || site === 'same-site')) {
      throw new ApiError(403, 'CROSS_SITE', 'Cross-site requests are not allowed.')
    }
    return await action()
  } catch (error) {
    if (isApiError(error)) {
      return json({ error: error.message, code: error.code } satisfies ApiErrorBody, error.status)
    }
    console.error('[video-fixer] request failed', error)
    return json({ error: 'Something went wrong on the server.', code: 'INTERNAL' } satisfies ApiErrorBody, 500)
  }
}

export function cleanFilename(raw: string): string {
  const name = (raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').split(/[/\\]/).pop() ?? '').trim()
  if (!name) throw new ApiError(400, 'INVALID_FILENAME', 'A file name is required.')
  if (name.length > MAX_FILENAME_LENGTH) {
    throw new ApiError(400, 'FILENAME_TOO_LONG', `File names are limited to ${MAX_FILENAME_LENGTH} characters.`)
  }
  if (!isSupportedVideoFilename(name)) {
    throw new ApiError(415, 'UNSUPPORTED_TYPE', `Unsupported file type. Use one of: ${ALLOWED_EXTENSIONS.join(', ')}.`)
  }
  return name
}

/** Streams the raw request body to a temp file, then hands it to the queue. */
export async function upload(request: Request): Promise<Job> {
  const query = new URL(request.url).searchParams
  const filename = cleanFilename(query.get('filename') ?? '')
  const quality = query.get('quality')
  if (!isQualityPreset(quality)) throw new ApiError(400, 'INVALID_QUALITY', 'Unknown quality preset.')
  const tooLarge = new ApiError(
    413,
    'FILE_TOO_LARGE',
    `This file is larger than the ${formatBytes(maxUploadBytes)} upload limit.`,
  )
  const header = request.headers.get('content-length')
  const declared = header === null ? null : Number(header)
  if (declared !== null && declared > maxUploadBytes) throw tooLarge
  const [ffmpeg, ffprobe] = await Promise.all([checkTool('ffmpeg'), checkTool('ffprobe')])
  if (!ffmpeg.available || !ffprobe.available) {
    throw new ApiError(503, 'TOOLS_UNAVAILABLE', 'ffmpeg and ffprobe are required to repair videos.')
  }
  if (!request.body) throw new ApiError(400, 'EMPTY_UPLOAD', 'The upload is empty.')

  const queue = getQueue()
  const id = randomUUID()
  const tmpPath = path.join(tmpDir, `${id}.part`)
  let bytes = 0
  try {
    mkdirSync(tmpDir, { recursive: true })
    await pipeline(
      Readable.fromWeb(request.body as unknown as NodeReadableStream),
      new Transform({
        transform(chunk: Buffer, _encoding, done) {
          bytes += chunk.length
          done(bytes > maxUploadBytes ? tooLarge : null, chunk)
        },
      }),
      createWriteStream(tmpPath),
      { signal: request.signal },
    )
    if (bytes === 0) throw new ApiError(400, 'EMPTY_UPLOAD', 'The upload is empty.')
    // A dropped connection can end the stream early without an error.
    if (declared !== null && bytes !== declared) {
      throw new ApiError(400, 'UPLOAD_INCOMPLETE', 'The upload was interrupted before it finished.')
    }
    return queue.enqueue({ id, filename, quality, tmpPath, bytes })
  } catch (error) {
    rmSync(tmpPath, { force: true })
    if (isApiError(error)) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOSPC') {
      throw new ApiError(507, 'DISK_FULL', 'Not enough disk space for this upload.')
    }
    console.error('[video-fixer] upload failed', error)
    throw new ApiError(400, 'UPLOAD_INCOMPLETE', 'The upload was interrupted before it finished.')
  }
}

/** Single byte range. null = unsatisfiable or malformed. */
export function parseRange(header: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (!match[1] && !match[2])) return null
  if (!match[1]) {
    const suffix = Number(match[2])
    return suffix > 0 && size > 0 ? { start: Math.max(0, size - suffix), end: size - 1 } : null
  }
  const start = Number(match[1])
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  return start <= end && start < size ? { start, end } : null
}

const rfc5987 = (value: string) =>
  encodeURIComponent(value).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

export function serveOutput(request: Request, id: string): Response {
  const job = getQueue().get(id)
  if (job.status !== 'completed') throw new ApiError(409, 'NOT_READY', 'This job has no fixed file yet.')
  let fd: number
  try {
    fd = openSync(outputPath(job), 'r')
  } catch {
    throw new ApiError(404, 'FILE_MISSING', 'The fixed file is no longer on disk.')
  }
  const { size } = fstatSync(fd)
  const download = new URL(request.url).searchParams.get('download') === '1'
  const stem = job.filename.slice(0, job.filename.lastIndexOf('.'))
  const headers = new Headers({
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${buildOutputBaseName(job.filename)}-fixed.mp4"; filename*=UTF-8''${rfc5987(`${stem}-fixed.mp4`)}`,
  })
  const rangeHeader = request.headers.get('range')
  const range = rangeHeader === null ? null : parseRange(rangeHeader, size)
  if (rangeHeader !== null && !range) {
    closeSync(fd)
    headers.set('Content-Range', `bytes */${size}`)
    return new Response(null, { status: 416, headers })
  }
  headers.set('Content-Length', String(range ? range.end - range.start + 1 : size))
  if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
  const status = range ? 206 : 200
  if (request.method === 'HEAD') {
    closeSync(fd)
    return new Response(null, { status, headers })
  }
  // The stream owns fd and closes it on end or cancel.
  const stream = createReadStream('', { fd, ...range })
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers })
}

export async function systemInfo(): Promise<SystemInfo> {
  const queue = getQueue()
  const [ffmpeg, ffprobe] = await Promise.all([checkTool('ffmpeg'), checkTool('ffprobe')])
  const disk = await statfs(storageDir).catch(() => null)
  return {
    ffmpeg,
    ffprobe,
    toolsReady: ffmpeg.available && ffprobe.available,
    storage: {
      usedBytes: directoryBytes(storageDir),
      freeBytes: disk ? disk.bavail * disk.bsize : null,
      totalBytes: disk ? disk.blocks * disk.bsize : null,
      directory: path.relative(process.cwd(), storageDir) || '.',
    },
    queue: { activeJobId: queue.activeJobId, concurrency: 1 },
    limits: { maxUploadBytes, allowedExtensions: [...ALLOWED_EXTENSIONS] },
    uptimeSeconds: process.uptime(),
  }
}
