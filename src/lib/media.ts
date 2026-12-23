/**
 * Client-safe media constants shared by the UI, API routes and ffmpeg worker.
 * Keep this file free of Node-only imports.
 */

export const QUALITY_PRESETS = {
  fast: {
    label: 'Fast',
    summary: 'Quickest pass, larger file.',
    detail: 'Ultrafast x264 · CRF 28',
    videoPreset: 'ultrafast',
    crf: 28,
  },
  balanced: {
    label: 'Balanced',
    summary: 'Good speed and file size.',
    detail: 'Veryfast x264 · CRF 23',
    videoPreset: 'veryfast',
    crf: 23,
  },
  high: {
    label: 'High',
    summary: 'Slower pass, cleaner picture.',
    detail: 'Medium x264 · CRF 20',
    videoPreset: 'medium',
    crf: 20,
  },
} as const

export type QualityPreset = keyof typeof QUALITY_PRESETS

export const QUALITY_PRESET_KEYS = Object.keys(
  QUALITY_PRESETS,
) as Array<QualityPreset>

export const DEFAULT_QUALITY: QualityPreset = 'balanced'

export function isQualityPreset(value: unknown): value is QualityPreset {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(QUALITY_PRESETS, value)
  )
}

/**
 * Extensions accepted by the intake. ffprobe remains the source of truth for
 * whether a file is actually decodable video.
 */
export const ALLOWED_EXTENSIONS = [
  'mp4',
  'm4v',
  'mov',
  'mkv',
  'webm',
  'avi',
  'ts',
  'mts',
  'm2ts',
  'mpg',
  'mpeg',
  '3gp',
  'flv',
  'wmv',
  'ogv',
] as const

export const ACCEPT_ATTRIBUTE = [
  'video/*',
  ...ALLOWED_EXTENSIONS.map((extension) => `.${extension}`),
].join(',')

/** 8 GiB per upload unless MAX_UPLOAD_BYTES overrides it on the server. */
export const DEFAULT_MAX_UPLOAD_BYTES = 8 * 1024 * 1024 * 1024

export const MAX_FILENAME_LENGTH = 500

export function getFileExtension(filename: string): string | null {
  const clean = filename.trim().toLowerCase()
  const dot = clean.lastIndexOf('.')
  if (dot <= 0 || dot === clean.length - 1) return null
  return clean.slice(dot + 1)
}

export function isSupportedVideoFilename(filename: string): boolean {
  const extension = getFileExtension(filename)
  return (
    extension !== null &&
    (ALLOWED_EXTENSIONS as ReadonlyArray<string>).includes(extension)
  )
}

/** A filesystem-safe base name for stored outputs. Display names stay untouched. */
export function buildOutputBaseName(filename: string): string {
  const extension = getFileExtension(filename)
  const rawStem =
    extension !== null
      ? filename.trim().slice(0, -(extension.length + 1))
      : filename.trim()
  const stem = rawStem
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 72)
  return stem.length > 0 ? stem : 'video'
}
