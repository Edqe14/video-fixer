import { useEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { Button, Loader, Select, cn } from '@cloudflare/kumo'
import { FolderOpenIcon } from '@phosphor-icons/react'

import { formatBytes, pluralize } from '#/lib/format'
import {
  ACCEPT_ATTRIBUTE,
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_QUALITY,
  QUALITY_PRESETS,
  QUALITY_PRESET_KEYS,
} from '#/lib/media'
import type { QualityPreset } from '#/lib/media'
import { isActiveStatus } from '#/lib/types'
import type { Job, SystemInfo } from '#/lib/types'
import { formatTicket } from './job-row'

const QUALITY_ITEMS = QUALITY_PRESET_KEYS.map((value) => ({
  value,
  label: QUALITY_PRESETS[value].label,
}))

const hasFiles = (event: DragEvent) =>
  event.dataTransfer.types.includes('Files')

/** Tear lines between the segments of the pass. */
const SEGMENT =
  'border-t border-dashed border-kumo-line px-5 py-5 sm:px-6 lg:border-t-0 lg:border-l'

export function IntakePass({
  jobs,
  system,
  quality,
  onQualityChange,
  onFiles,
}: {
  jobs: Job[] | null
  system: SystemInfo | null
  quality: QualityPreset
  onQualityChange: (quality: QualityPreset) => void
  onFiles: (files: File[]) => void
}) {
  return (
    <section
      aria-label="Video intake"
      className="grid grid-cols-1 overflow-hidden rounded-xl bg-kumo-base shadow-sm ring-1 ring-kumo-line md:max-lg:grid-cols-2 lg:grid-cols-[minmax(0,1.6fr)_minmax(240px,0.72fr)_minmax(240px,0.72fr)]"
    >
      <DropZone system={system} onFiles={onFiles} />
      <div className={SEGMENT}>
        <Select
          label="Recode quality"
          className="w-full"
          items={QUALITY_ITEMS}
          value={quality}
          onValueChange={(value) => onQualityChange(value ?? DEFAULT_QUALITY)}
          description={
            <>
              {QUALITY_PRESETS[quality].summary}
              <span className="mt-1 block font-mono text-xs">
                {QUALITY_PRESETS[quality].detail}
              </span>
            </>
          }
        />
      </div>
      <BenchState
        jobs={jobs}
        className={cn(SEGMENT, 'md:max-lg:border-l')}
      />
    </section>
  )
}

function DropZone({
  system,
  onFiles,
}: {
  system: SystemInfo | null
  onFiles: (files: File[]) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const offline = system !== null && !system.toolsReady
  const limit = formatBytes(
    system?.limits.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES,
  ).replace(/\.0+ /, ' ')

  // A file dropped beside the zone would otherwise replace the page.
  useEffect(() => {
    const block = (event: globalThis.DragEvent) => event.preventDefault()
    window.addEventListener('dragover', block)
    window.addEventListener('drop', block)
    return () => {
      window.removeEventListener('dragover', block)
      window.removeEventListener('drop', block)
    }
  }, [])

  return (
    <div
      data-dropzone
      onDragEnter={(event) => hasFiles(event) && setDragging(true)}
      onDragOver={(event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragging(false)
        }
      }}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        onFiles(Array.from(event.dataTransfer.files))
      }}
      className={cn(
        'flex flex-col justify-center gap-5 rounded-t-xl px-5 py-6 sm:px-6 sm:py-7 md:max-lg:col-span-2 lg:rounded-l-xl lg:rounded-tr-none',
        dragging
          ? 'bg-kumo-info-tint ring-2 ring-kumo-brand ring-inset'
          : 'bg-kumo-elevated',
      )}
    >
      <div className="grid gap-1.5">
        <h2 className="text-xl font-semibold text-balance">
          {dragging ? 'Release to add these videos' : 'Drop videos here to repair'}
        </h2>
        <p className="max-w-[54ch] text-pretty text-kumo-subtle">
          Broken duration, looping playback, or bad seeking? Recode to a clean
          MP4 with honest timestamps.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <Button
          id="browse-videos"
          variant="primary"
          size="lg"
          icon={FolderOpenIcon}
          disabled={offline}
          title={offline ? 'ffmpeg and ffprobe are not available' : undefined}
          onClick={() => inputRef.current?.click()}
        >
          Browse videos
        </Button>
        <p className="min-w-0 text-kumo-subtle">
          MP4, MOV, MKV, WebM, AVI, TS and more, up to {limit} each
        </p>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPT_ATTRIBUTE}
          aria-label="Choose videos to repair"
          tabIndex={-1}
          className="sr-only"
          onChange={(event) => {
            onFiles(Array.from(event.target.files ?? []))
            // Lets the same file be chosen again.
            event.target.value = ''
          }}
        />
      </div>
    </div>
  )
}

const BENCH_VERB = {
  probing: 'Checking',
  processing: 'Recoding',
  finalizing: 'Verifying',
} as const

function BenchState({
  jobs,
  className,
}: {
  jobs: Job[] | null
  className: string
}) {
  const active = jobs?.find((job) => isActiveStatus(job.status))
  const waiting = jobs?.filter((job) => job.status === 'queued').length ?? 0
  const verb = active && BENCH_VERB[active.status as keyof typeof BENCH_VERB]

  return (
    <div className={cn(className, 'flex flex-col gap-2')}>
      <h2 className="font-medium">Bench</h2>
      <div className="flex min-h-9 items-center gap-2 text-lg font-semibold">
        {active && <Loader size="sm" aria-label="Working" />}
        {jobs === null
          ? 'Checking the queue'
          : active
            ? `${verb} ${formatTicket(active)}`
            : 'Idle'}
      </div>
      <p className="text-sm leading-snug text-kumo-subtle">
        {active && (
          <span className="block truncate" title={active.filename}>
            {active.filename}
          </span>
        )}
        <span className="block">
          {waiting > 0
            ? `${pluralize(waiting, 'job')} waiting, first in, first out`
            : 'One job at a time, first in, first out'}
        </span>
      </p>
    </div>
  )
}
