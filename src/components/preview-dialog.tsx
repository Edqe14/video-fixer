import { useState } from 'react'
import { LayerDialog } from '@cloudflare/kumo'

import { getJobFileUrl } from '#/lib/api'
import { formatBytes, formatTimecode } from '#/lib/format'
import type { Job } from '#/lib/types'
import { formatTicket } from './job-row'

/** `job` stays set while the dialog closes, so its content does not blank out. */
export function PreviewDialog({
  job,
  open,
  onOpenChange,
}: {
  job: Job | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange}>
      <LayerDialog.Content size="lg">
        <LayerDialog.Title>
          <span className="wrap-anywhere">{job?.filename ?? 'Fixed video'}</span>
        </LayerDialog.Title>
        <LayerDialog.Description>
          {job ? durationSentence(job) : 'No video selected.'}
        </LayerDialog.Description>
        <LayerDialog.Body>
          {job && <Player key={job.id} job={job} />}
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel="Close">
          <LayerDialog.Action
            onClick={() => {
              if (!job) return
              const link = document.createElement('a')
              link.href = getJobFileUrl(job.id, true)
              link.download = ''
              link.click()
            }}
          >
            Download MP4
          </LayerDialog.Action>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  )
}

function durationSentence({ evidence, output }: Job): string {
  const fixed = formatTimecode(output?.durationSeconds ?? null)
  if (!evidence?.broken) return `The fixed file runs ${fixed}.`
  return evidence.reportedSeconds === null
    ? `The header had no duration. The fixed file runs ${fixed}.`
    : `The header reported ${formatTimecode(evidence.reportedSeconds)}. The fixed file runs ${fixed}.`
}

function Player({ job }: { job: Job }) {
  const [failed, setFailed] = useState(false)
  const video = job.output?.video
  const facts = [
    formatTicket(job),
    video?.width && video.height ? `${video.width}×${video.height}` : null,
    video?.codec,
    formatBytes(job.outputBytes),
  ].filter(Boolean)

  return (
    <div className="grid gap-3">
      {failed ? (
        <p role="alert" className="py-8 text-center text-kumo-danger">
          This file could not be played. It may have been removed from storage.
        </p>
      ) : (
        <video
          controls
          playsInline
          preload="metadata"
          src={getJobFileUrl(job.id)}
          aria-label={`Fixed video: ${job.filename}`}
          onError={() => setFailed(true)}
          className="aspect-video max-h-[60vh] w-full rounded-lg bg-black"
        />
      )}
      <p className="text-kumo-subtle tabular-nums">{facts.join(' · ')}</p>
    </div>
  )
}
