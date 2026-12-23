import type {
  ApiErrorBody,
  CleanupResponse,
  DeleteJobResponse,
  Job,
  JobResponse,
  JobsResponse,
  SystemInfo,
} from './types'
import type { QualityPreset } from './media'

export class ApiError extends Error {
  readonly status: number
  readonly code: string | undefined

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

const UNREACHABLE = 'The local server did not respond. Check that it is still running.'

function toApiError(status: number, body: unknown): ApiError {
  const { error, code } = (body ?? {}) as Partial<ApiErrorBody>
  return new ApiError(
    typeof error === 'string' && error
      ? error
      : `The server answered with status ${status}.`,
    status,
    typeof code === 'string' ? code : undefined,
  )
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, { cache: 'no-store', ...init })
  } catch (error) {
    if (init?.signal?.aborted) throw error
    throw new ApiError(UNREACHABLE, 0)
  }
  const body: unknown = await response.json().catch(() => null)
  // A 200 without JSON is a proxy or fallback page, not our API.
  if (!response.ok || body === null) throw toApiError(response.status, body)
  return body as T
}

const jobPath = (id: string) => `/api/jobs/${encodeURIComponent(id)}`

export const fetchJobs = (signal?: AbortSignal) =>
  request<JobsResponse>('/api/jobs', { signal })

export const fetchSystem = (signal?: AbortSignal) =>
  request<SystemInfo>('/api/system', { signal })

export const cancelJob = (id: string) =>
  request<JobResponse>(`${jobPath(id)}/cancel`, { method: 'POST' })

export const retryJob = (id: string) =>
  request<JobResponse>(`${jobPath(id)}/retry`, { method: 'POST' })

export const deleteJob = (id: string) =>
  request<DeleteJobResponse>(jobPath(id), { method: 'DELETE' })

export const cleanupFinished = () =>
  request<CleanupResponse>('/api/cleanup', { method: 'POST' })

export const getJobFileUrl = (id: string, download = false) =>
  `${jobPath(id)}/file${download ? '?download=1' : ''}`

/** XHR rather than fetch: only XHR reports upload progress. */
export function uploadVideo(
  file: File,
  quality: QualityPreset,
  onProgress: (loadedBytes: number) => void,
): { promise: Promise<Job>; abort: () => void } {
  const xhr = new XMLHttpRequest()
  const promise = new Promise<Job>((resolve, reject) => {
    const query = new URLSearchParams({ filename: file.name, quality })
    xhr.open('POST', `/api/jobs?${query}`)
    xhr.setRequestHeader(
      'Content-Type',
      file.type || 'application/octet-stream',
    )
    xhr.upload.onprogress = (event) => onProgress(event.loaded)
    xhr.onload = () => {
      let body: unknown = null
      try {
        body = JSON.parse(xhr.responseText)
      } catch {
        // Handled below: a missing body is reported through the status code.
      }
      const job = (body as Partial<JobResponse> | null)?.job
      if (xhr.status >= 200 && xhr.status < 300 && job) resolve(job)
      else reject(toApiError(xhr.status, body))
    }
    xhr.onerror = () =>
      reject(new ApiError('The upload was interrupted before it finished.', 0))
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'))
    xhr.send(file)
  })
  return { promise, abort: () => xhr.abort() }
}
