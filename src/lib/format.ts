/** Display formatters shared by the client. Keep deterministic and locale-tolerant. */

export function formatTimecode(seconds: number | null, decimals = 1): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—'
  const safeDecimals = Math.max(0, Math.min(2, decimals))
  const factor = 10 ** safeDecimals
  const totalUnits = Math.round(seconds * factor)
  const unitSeconds = Math.floor(totalUnits / factor)
  const fraction = totalUnits % factor
  const hours = Math.floor(unitSeconds / 3600)
  const minutes = Math.floor((unitSeconds % 3600) / 60)
  const secs = unitSeconds % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  const fractionText =
    safeDecimals > 0 ? `.${String(fraction).padStart(safeDecimals, '0')}` : ''
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(secs)}${fractionText}`
  }
  return `${pad(minutes)}:${pad(secs)}${fractionText}`
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return '—'
  }
  if (bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(digits)} ${units[unitIndex]}`
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—'
  if (seconds < 1) return '<1s'
  if (seconds < 10) return `${Math.ceil(seconds)}s`
  if (seconds < 60) return `${Math.round(seconds)}s`
  const total = Math.round(seconds)
  const minutes = Math.floor(total / 60)
  const secs = total % 60
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60)
    return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
  }
  return `${minutes}m ${String(secs).padStart(2, '0')}s`
}

export function formatSpeed(speed: number | null): string {
  if (speed === null || !Number.isFinite(speed) || speed <= 0) return '—'
  return `${speed >= 10 ? speed.toFixed(0) : speed.toFixed(1)}×`
}

export function formatDelta(seconds: number): string {
  const rounded = Math.round(seconds * 10) / 10
  const sign = rounded > 0 ? '+' : rounded < 0 ? '-' : '±'
  return `${sign}${Math.abs(rounded).toFixed(1)}s`
}

export function pluralize(
  count: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : plural}`
}

export function formatTimestamp(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  } catch {
    return date.toISOString()
  }
}

export function formatShortError(message: string, maxLength = 180): string {
  const clean = message.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLength) return clean
  return `${clean.slice(0, maxLength - 1).trimEnd()}…`
}
