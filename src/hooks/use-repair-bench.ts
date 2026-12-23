import { useEffect, useRef, useState } from 'react'
import { safeRandomId, useKumoToastManager } from '@cloudflare/kumo'

import {
  cancelJob,
  cleanupFinished,
  deleteJob,
  fetchJobs,
  fetchSystem,
  retryJob,
  uploadVideo,
} from '#/lib/api'
import { formatBytes, pluralize } from '#/lib/format'
import {
  DEFAULT_MAX_UPLOAD_BYTES,
  isSupportedVideoFilename,
} from '#/lib/media'
import type { QualityPreset } from '#/lib/media'
import { isTerminalStatus } from '#/lib/types'
import type { Job, SystemInfo } from '#/lib/types'

export type JobAction = 'cancel' | 'retry' | 'delete'

export interface PendingUpload {
  id: string
  filename: string
  sizeBytes: number
  loadedBytes: number
  status: 'waiting' | 'uploading' | 'failed'
  error: string | null
}

const BUSY_POLL_MS = 700
const IDLE_POLL_MS = 3000
const SYSTEM_POLL_MS = 8000

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong.'

/** The server lists live jobs before finished ones; keep that order locally. */
function upsertJob(jobs: Job[], job: Job): Job[] {
  if (jobs.some((item) => item.id === job.id)) {
    return jobs.map((item) => (item.id === job.id ? job : item))
  }
  const firstFinished = jobs.findIndex((item) => isTerminalStatus(item.status))
  const index = firstFinished === -1 ? jobs.length : firstFinished
  return [...jobs.slice(0, index), job, ...jobs.slice(index)]
}

export function useRepairBench() {
  const toasts = useKumoToastManager()
  /** Null until the first successful response. */
  const [jobs, setJobs] = useState<Job[] | null>(null)
  const [system, setSystem] = useState<SystemInfo | null>(null)
  const [jobsError, setJobsError] = useState<string | null>(null)
  const [systemError, setSystemError] = useState<string | null>(null)
  const [uploads, setUploads] = useState<PendingUpload[]>([])
  const [busyJobs, setBusyJobs] = useState<Record<string, JobAction>>({})
  const [cleaning, setCleaning] = useState(false)

  const uploadQueue = useRef<
    Array<{ id: string; file: File; quality: QualityPreset }>
  >([])
  const activeUpload = useRef<{ id: string; abort: () => void } | null>(null)
  const refreshRef = useRef<(includeSystem?: boolean) => void>(() => {})
  const refresh = (includeSystem = true) => refreshRef.current(includeSystem)

  useEffect(() => {
    let timer: number | undefined
    let jobsRequest: AbortController | null = null
    let systemRequest: AbortController | null = null
    let finishedIds: Set<string> | null = null

    const loadSystem = async () => {
      systemRequest?.abort()
      const { signal } = (systemRequest = new AbortController())
      try {
        const next = await fetchSystem(signal)
        if (signal.aborted) return
        setSystem(next)
        setSystemError(null)
      } catch (error) {
        if (!signal.aborted) setSystemError(messageOf(error))
      }
    }

    const poll = async () => {
      window.clearTimeout(timer)
      // Superseding the request in flight stops an older snapshot from
      // overwriting the result of an action.
      jobsRequest?.abort()
      const { signal } = (jobsRequest = new AbortController())
      let delay = IDLE_POLL_MS
      try {
        const next = await fetchJobs(signal)
        if (signal.aborted) return
        setJobs(next.jobs)
        setJobsError(null)

        const finished = next.jobs.filter((job) => isTerminalStatus(job.status))
        // Finishing a job changes what is on disk, so refresh storage with it.
        const known = finishedIds
        if (known && finished.some((job) => !known.has(job.id))) {
          void loadSystem()
        }
        finishedIds = new Set(finished.map((job) => job.id))

        if (finished.length < next.jobs.length || activeUpload.current) {
          delay = BUSY_POLL_MS
        }
      } catch (error) {
        if (signal.aborted) return
        setJobsError(messageOf(error))
      }
      if (!document.hidden) timer = window.setTimeout(poll, delay)
    }

    const refreshAll = (includeSystem = true) => {
      void poll()
      if (includeSystem) void loadSystem()
    }
    const onVisibilityChange = () => {
      if (document.hidden) window.clearTimeout(timer)
      else refreshAll()
    }
    const onFocus = () => refreshAll()

    refreshRef.current = refreshAll
    refreshAll()
    const systemTimer = window.setInterval(() => {
      if (!document.hidden) void loadSystem()
    }, SYSTEM_POLL_MS)
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', onFocus)

    return () => {
      refreshRef.current = () => {}
      window.clearTimeout(timer)
      window.clearInterval(systemTimer)
      jobsRequest?.abort()
      systemRequest?.abort()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  const patchUpload = (id: string, patch: Partial<PendingUpload>) =>
    setUploads((current) =>
      current.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    )
  const removeUpload = (id: string) =>
    setUploads((current) => current.filter((item) => item.id !== id))

  /** Sends queued files one at a time, in the order they were chosen. */
  const pumpUploads = async () => {
    if (activeUpload.current) return
    let next = uploadQueue.current.shift()
    while (next) {
      const { id, file, quality } = next
      const upload = uploadVideo(file, quality, (loadedBytes) =>
        patchUpload(id, { loadedBytes }),
      )
      activeUpload.current = { id, abort: upload.abort }
      patchUpload(id, { status: 'uploading' })
      try {
        const job = await upload.promise
        setJobs((current) => upsertJob(current ?? [], job))
        removeUpload(id)
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          removeUpload(id)
        } else {
          patchUpload(id, { status: 'failed', error: messageOf(error) })
        }
      }
      activeUpload.current = null
      refresh()
      next = uploadQueue.current.shift()
    }
  }

  const addFiles = (files: File[], quality: QualityPreset) => {
    if (files.length === 0) return
    if (system && !system.toolsReady) {
      toasts.add({
        variant: 'error',
        title: 'Engine offline',
        description: 'Videos can be added once ffmpeg and ffprobe are available.',
      })
      return
    }

    const maxBytes = system?.limits.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES
    const unsupported = files.filter(
      (file) => !isSupportedVideoFilename(file.name),
    )
    const tooLarge = files.filter(
      (file) => isSupportedVideoFilename(file.name) && file.size > maxBytes,
    )
    const names = (list: File[]) =>
      list.length === 1
        ? list[0].name
        : `${list[0].name} and ${list.length - 1} more`

    if (unsupported.length > 0) {
      toasts.add({
        variant: 'error',
        title: 'Not a supported video file',
        description: `Skipped ${names(unsupported)}.`,
      })
    }
    if (tooLarge.length > 0) {
      toasts.add({
        variant: 'error',
        title: `Larger than the ${formatBytes(maxBytes)} limit`,
        description: `Skipped ${names(tooLarge)}.`,
      })
    }

    const accepted = files
      .filter((file) => !unsupported.includes(file) && !tooLarge.includes(file))
      .map((file) => ({ id: safeRandomId(), file, quality }))
    if (accepted.length === 0) return

    uploadQueue.current.push(...accepted)
    setUploads((current) => [
      ...current,
      ...accepted.map(({ id, file }) => ({
        id,
        filename: file.name,
        sizeBytes: file.size,
        loadedBytes: 0,
        status: 'waiting' as const,
        error: null,
      })),
    ])
    void pumpUploads()
  }

  /** Cancels a waiting or running upload, or dismisses a failed one. */
  const dismissUpload = (id: string) => {
    if (activeUpload.current?.id === id) {
      activeUpload.current.abort()
      return
    }
    uploadQueue.current = uploadQueue.current.filter((item) => item.id !== id)
    removeUpload(id)
  }

  const runJobAction = async (job: Job, action: JobAction) => {
    if (busyJobs[job.id]) return
    setBusyJobs((current) => ({ ...current, [job.id]: action }))
    try {
      if (action === 'delete') {
        const { freedBytes } = await deleteJob(job.id)
        setJobs((current) =>
          current ? current.filter((item) => item.id !== job.id) : current,
        )
        toasts.add({
          variant: 'success',
          title: `Removed ${job.filename}`,
          description: `${formatBytes(freedBytes)} freed.`,
        })
      } else {
        const response = await (action === 'cancel' ? cancelJob : retryJob)(
          job.id,
        )
        setJobs((current) => upsertJob(current ?? [], response.job))
        toasts.add({
          variant: action === 'cancel' ? 'default' : 'info',
          title: action === 'cancel' ? 'Job cancelled' : 'Back in the queue',
          description: job.filename,
        })
      }
    } catch (error) {
      toasts.add({
        variant: 'error',
        title: `Could not ${action} ${job.filename}`,
        description: messageOf(error),
      })
    } finally {
      setBusyJobs(({ [job.id]: _done, ...rest }) => rest)
      refresh()
    }
  }

  /** Resolves true when the cleanup went through. */
  const cleanUp = async (): Promise<boolean> => {
    setCleaning(true)
    try {
      const { removed, freedBytes } = await cleanupFinished()
      toasts.add({
        variant: 'success',
        title: `Cleaned up ${pluralize(removed, 'job')}`,
        description: `${formatBytes(freedBytes)} freed.`,
      })
      return true
    } catch (error) {
      toasts.add({
        variant: 'error',
        title: 'Cleanup did not finish',
        description: messageOf(error),
      })
      return false
    } finally {
      setCleaning(false)
      refresh()
    }
  }

  return {
    jobs,
    system,
    connectionError: jobsError ?? systemError,
    uploads,
    busyJobs,
    cleaning,
    refresh,
    addFiles,
    dismissUpload,
    runJobAction,
    cleanUp,
  }
}
