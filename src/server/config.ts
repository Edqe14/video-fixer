import path from 'node:path'
import { DEFAULT_MAX_UPLOAD_BYTES, buildOutputBaseName, getFileExtension } from '../lib/media.ts'

export const storageDir = path.resolve(process.cwd(), process.env.STORAGE_DIR || 'storage')

const envMaxUpload = Number(process.env.MAX_UPLOAD_BYTES)
export const maxUploadBytes =
  Number.isFinite(envMaxUpload) && envMaxUpload > 0 ? Math.floor(envMaxUpload) : DEFAULT_MAX_UPLOAD_BYTES

export const ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg'
export const ffprobePath = process.env.FFPROBE_PATH || 'ffprobe'

export const jobsFile = path.join(storageDir, 'jobs.json')
export const tmpDir = path.join(storageDir, 'tmp')

// `id` must be a server-generated UUID; the queue rejects anything else when loading jobs.json.
export const uploadDir = (id: string) => path.join(storageDir, 'uploads', id)
export const outputDir = (id: string) => path.join(storageDir, 'outputs', id)

export const sourcePath = (job: { id: string; filename: string }) =>
  path.join(uploadDir(job.id), `source.${getFileExtension(job.filename)}`)

export const outputPath = (job: { id: string; filename: string }) =>
  path.join(outputDir(job.id), `${buildOutputBaseName(job.filename)}-fixed.mp4`)
