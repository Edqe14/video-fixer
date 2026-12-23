import { useState } from 'react'
import { Banner } from '@cloudflare/kumo'
import { PlugsIcon, WarningCircleIcon } from '@phosphor-icons/react'
import { createFileRoute } from '@tanstack/react-router'

import { IntakePass } from '#/components/intake-pass'
import { PreviewDialog } from '#/components/preview-dialog'
import { RepairBoard } from '#/components/repair-board'
import { StorageStrip } from '#/components/storage-strip'
import { TopBar } from '#/components/top-bar'
import { UploadStrip } from '#/components/upload-strip'
import { useRepairBench } from '#/hooks/use-repair-bench'
import { DEFAULT_QUALITY } from '#/lib/media'
import type { QualityPreset } from '#/lib/media'
import { isActiveStatus } from '#/lib/types'
import type { Job, SystemInfo } from '#/lib/types'

export const Route = createFileRoute('/')({ component: Home })

function Home() {
  const bench = useRepairBench()
  const { jobs, system, connectionError, uploads } = bench
  const [quality, setQuality] = useState<QualityPreset>(DEFAULT_QUALITY)
  const [previewJob, setPreviewJob] = useState<Job | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)

  return (
    <>
      <TopBar system={system} disconnected={connectionError !== null} />
      <main className="mx-auto grid max-w-[1240px] grid-cols-1 gap-6 px-4 pt-6 pb-10 sm:px-6">
        <IntakePass
          jobs={jobs}
          system={system}
          quality={quality}
          onQualityChange={setQuality}
          onFiles={(files) => bench.addFiles(files, quality)}
        />

        {connectionError !== null ? (
          <Banner
            variant="alert"
            icon={<PlugsIcon weight="fill" />}
            title="Can't reach the local server"
            description={connectionError}
            action={
              <Banner.Action onClick={() => bench.refresh()}>
                Retry
              </Banner.Action>
            }
          />
        ) : (
          system &&
          !system.toolsReady && (
            <Banner
              variant="error"
              icon={<WarningCircleIcon weight="fill" />}
              title="Engine offline"
              description={engineProblem(system)}
            />
          )
        )}

        {uploads.length > 0 && (
          <UploadStrip uploads={uploads} onDismiss={bench.dismissUpload} />
        )}

        <RepairBoard
          jobs={jobs}
          loadFailed={connectionError !== null}
          busyJobs={bench.busyJobs}
          onAction={bench.runJobAction}
          onPreview={(job) => {
            setPreviewJob(job)
            setPreviewOpen(true)
          }}
        />

        <StorageStrip
          jobs={jobs}
          system={system}
          cleaning={bench.cleaning}
          onCleanUp={bench.cleanUp}
        />
      </main>

      <PreviewDialog
        job={previewJob}
        open={previewOpen}
        onOpenChange={setPreviewOpen}
      />
      <p role="status" className="sr-only">
        {jobs && queueSummary(jobs)}
      </p>
    </>
  )
}

function engineProblem({ ffmpeg, ffprobe }: SystemInfo): string {
  const problems = [ffmpeg, ffprobe]
    .filter((tool) => !tool.available)
    .map((tool) => tool.error ?? `${tool.path} is not available.`)
    .map((text) => (/[.!?]$/.test(text) ? text : `${text}.`))
  return `${problems.join(' ')} Install ffmpeg and ffprobe, or set FFMPEG_PATH and FFPROBE_PATH, then restart.`
}

/** Changes only when a job changes state, so progress ticks stay silent. */
function queueSummary(jobs: Job[]): string {
  const count = (matches: (job: Job) => boolean) => jobs.filter(matches).length
  return [
    `${count((job) => isActiveStatus(job.status))} on the bench`,
    `${count((job) => job.status === 'queued')} waiting`,
    `${count((job) => job.status === 'completed')} fixed`,
    `${count((job) => job.status === 'failed')} failed`,
  ].join(', ')
}
