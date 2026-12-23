import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Badge, Button, LinkButton, Loader, Meter, cn } from '@cloudflare/kumo'
import {
  ArrowClockwiseIcon,
  ArrowRightIcon,
  DownloadSimpleIcon,
  PlayIcon,
  TrashIcon,
  WarningIcon,
  XIcon,
} from '@phosphor-icons/react'

import type { JobAction } from '#/hooks/use-repair-bench'
import { getJobFileUrl } from '#/lib/api'
import {
  formatBytes,
  formatDelta,
  formatEta,
  formatShortError,
  formatSpeed,
  formatTimecode,
  formatTimestamp,
} from '#/lib/format'
import { QUALITY_PRESETS } from '#/lib/media'
import type { Job, JobStatus } from '#/lib/types'

/**
 * One grid shared by the column header, job rows and skeletons. Every track
 * has a fixed or fractional size, because each row is its own grid and an
 * `auto` track would break the column alignment between rows.
 */
export const BOARD_GRID =
  'grid gap-x-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(200px,0.95fr)_104px_minmax(170px,1fr)_128px] xl:grid-cols-[minmax(0,1.4fr)_minmax(210px,0.95fr)_104px_minmax(180px,1fr)_208px]'

export const ROW_GRID = cn(
  BOARD_GRID,
  'grid-cols-[minmax(0,1fr)_auto] gap-y-4 px-4 py-4 sm:px-6 md:max-lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:gap-y-0',
)

export const formatTicket = (job: Pick<Job, 'sequence'>) =>
  `#${String(job.sequence).padStart(3, '0')}`

const STATUS_LABEL: Record<JobStatus, string> = {
  queued: 'Queued',
  probing: 'Probing',
  processing: 'Recoding',
  finalizing: 'Finalizing',
  completed: 'Fixed',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

function StatusBadge({ status }: { status: JobStatus }) {
  const label = STATUS_LABEL[status]
  switch (status) {
    case 'completed':
      return <Badge variant="success" appearance="dot">{label}</Badge>
    case 'failed':
      return <Badge variant="error" appearance="dot">{label}</Badge>
    case 'cancelled':
      return <Badge variant="warning" appearance="dot">{label}</Badge>
    case 'queued':
      return <Badge variant="neutral" appearance="dot">{label}</Badge>
    default:
      // Kumo's dot badge has no info colour. The filled one also makes the
      // single job on the bench stand out from the rest of the board.
      return <Badge variant="info">{label}</Badge>
  }
}

function flashTone(status: JobStatus): string {
  if (status === 'completed') return 'success'
  if (status === 'failed' || status === 'cancelled') return 'danger'
  return 'info'
}

export function JobRow({
  job,
  busyAction,
  onAction,
  onPreview,
}: {
  job: Job
  busyAction: JobAction | undefined
  onAction: (action: JobAction) => void
  onPreview: () => void
}) {
  const previousStatus = useRef(job.status)
  const [flash, setFlash] = useState<string>()

  useEffect(() => {
    if (previousStatus.current === job.status) return
    previousStatus.current = job.status
    setFlash(flashTone(job.status))
  }, [job.status])

  // On phones these short states share one line with their only action.
  const compact = job.status === 'queued' || job.status === 'probing'
  const resolution =
    job.source?.video?.width && job.source.video.height
      ? `${job.source.video.width}×${job.source.video.height}`
      : null
  const meta = [
    formatBytes(job.sourceBytes),
    resolution,
    QUALITY_PRESETS[job.quality].label,
  ].filter(Boolean)

  return (
    <li
      data-job-id={job.id}
      data-status={job.status}
      data-flash={flash}
      onAnimationEnd={(event) => {
        if (event.animationName === 'job-flash') setFlash(undefined)
      }}
      className={cn(
        ROW_GRID,
        'job-row relative isolate border-t border-kumo-hairline bg-kumo-base first:border-t-0',
      )}
    >
      <div className="col-start-1 row-start-1 min-w-0 md:max-lg:col-span-2 lg:col-auto">
        <h3
          className="line-clamp-2 font-medium wrap-anywhere"
          title={job.filename}
        >
          {job.filename}
        </h3>
        <p className="mt-0.5 text-sm text-kumo-subtle tabular-nums">
          <span className="font-mono text-xs">{formatTicket(job)}</span>
          {meta.map((item) => ` · ${item}`)}
        </p>
      </div>

      <div className="col-span-2 min-w-0 md:max-lg:col-span-1 lg:col-auto lg:row-start-1">
        <DurationLedger job={job} />
      </div>

      <div className="col-start-2 row-start-1 max-lg:justify-self-end md:max-lg:col-start-3 lg:col-auto">
        <StatusBadge status={job.status} />
      </div>

      <div
        className={cn(
          'min-w-0 md:max-lg:col-span-1 lg:col-auto lg:row-start-1',
          !compact && 'col-span-2',
        )}
      >
        <JobProgressCell job={job} />
      </div>

      <div
        className={cn(
          'flex flex-wrap items-start gap-2 md:max-lg:col-span-1 md:justify-end lg:col-auto lg:row-start-1',
          !compact && 'col-span-2',
        )}
      >
        <JobActions
          job={job}
          busyAction={busyAction}
          onAction={onAction}
          onPreview={onPreview}
        />
      </div>
    </li>
  )
}

function LedgerValue({
  label,
  children,
  className,
}: {
  label: string
  children: ReactNode
  className?: string
}) {
  return (
    <div>
      <dt className="text-xs text-kumo-subtle">{label}</dt>
      <dd
        className={cn(
          'min-w-20 font-mono font-semibold whitespace-nowrap tabular-nums',
          className,
        )}
      >
        {children}
      </dd>
    </div>
  )
}

/** Header duration on the left, what the file really holds on the right. */
function DurationLedger({ job }: { job: Job }) {
  const { evidence, output, status } = job
  const fixed = status === 'completed'
  const real = fixed
    ? (output?.durationSeconds ?? null)
    : (evidence?.effectiveSeconds ?? null)

  return (
    <div className="grid gap-1">
      <dl className="flex items-end gap-3">
        <LedgerValue
          label="Header"
          className={cn(
            !evidence && 'text-kumo-subtle',
            evidence?.broken && fixed && 'font-normal text-kumo-subtle',
          )}
        >
          {evidence && evidence.reportedSeconds === null
            ? 'Missing'
            : formatTimecode(evidence?.reportedSeconds ?? null)}
        </LedgerValue>
        <span className="flex h-lh items-center text-kumo-subtle">
          <ArrowRightIcon aria-hidden="true" />
        </span>
        <LedgerValue
          label={fixed ? 'Fixed' : 'Content'}
          className={cn(
            real === null && 'text-kumo-subtle',
            fixed && 'text-kumo-success',
          )}
        >
          {formatTimecode(real)}
        </LedgerValue>
      </dl>
      <p className="text-sm">{durationNote(job, real)}</p>
    </div>
  )
}

function durationNote(job: Job, real: number | null): ReactNode {
  const { evidence, status } = job
  if (!evidence) {
    const text =
      status === 'queued'
        ? 'Awaiting probe'
        : status === 'probing'
          ? 'Measuring header and packets'
          : 'Not measured'
    return <span className="text-kumo-subtle">{text}</span>
  }
  if (!evidence.broken) {
    return <span className="text-kumo-subtle">Header matches content</span>
  }

  const reported = evidence.reportedSeconds
  const delta = reported === null || real === null ? null : real - reported
  if (status === 'completed') {
    return (
      <span className="text-kumo-success tabular-nums">
        {delta === null
          ? 'Duration restored'
          : `${delta < 0 ? 'Corrected' : 'Restored'} ${formatDelta(delta)}`}
      </span>
    )
  }
  return (
    <span className="flex items-start gap-1.5 tabular-nums">
      {/* Warning-coloured text misses AA contrast on white; the icon carries it. */}
      <span className="flex h-lh items-center text-kumo-warning">
        <WarningIcon weight="fill" aria-hidden="true" />
      </span>
      {delta === null
        ? 'No duration in header'
        : `Header is off by ${formatDelta(Math.abs(delta)).slice(1)}`}
    </span>
  )
}

function JobProgressCell({ job }: { job: Job }) {
  const { progress } = job

  switch (job.status) {
    case 'queued':
      return (
        <ProgressText
          title={
            job.queuePosition === null
              ? 'Waiting'
              : job.queuePosition === 1
                ? 'Next up'
                : `Number ${job.queuePosition} in line`
          }
        >
          Waiting for the bench
        </ProgressText>
      )

    case 'probing':
      return (
        <ProgressText
          title={
            <span className="flex items-center gap-2">
              <Loader size={14} aria-label="Probing" />
              Reading the file
            </span>
          }
        >
          Comparing timestamps
        </ProgressText>
      )

    case 'processing':
    case 'finalizing': {
      const total = job.evidence?.effectiveSeconds ?? null
      const processed = formatTimecode(progress.processedSeconds ?? 0)
      const rate = [
        progress.speed !== null && formatSpeed(progress.speed),
        progress.etaSeconds !== null && `${formatEta(progress.etaSeconds)} left`,
      ].filter(Boolean)
      const detail =
        job.status === 'finalizing' ? (
          'Checking the new file'
        ) : (
          <>
            {total === null
              ? `${processed} written`
              : `${processed} of ${formatTimecode(total)}`}
            {rate.length > 0 && (
              <span className="block">{rate.join(' · ')}</span>
            )}
          </>
        )

      if (progress.percent === null) {
        return (
          <ProgressText
            title={
              <span className="flex items-center gap-2">
                <Loader size={14} aria-label="Recoding" />
                Length unknown
              </span>
            }
          >
            {detail}
          </ProgressText>
        )
      }
      return (
        <div className="grid gap-1.5">
          <Meter
            role="progressbar"
            label="Encoded"
            value={progress.percent}
            customValue={`${Math.round(progress.percent)}%`}
            className="gap-1.5"
            indicatorClassName="duration-700 ease-linear motion-reduce:transition-none"
          />
          <p className="text-sm text-kumo-subtle tabular-nums">{detail}</p>
        </div>
      )
    }

    case 'completed':
      return (
        <ProgressText
          title={
            <span className="flex flex-wrap items-center gap-x-1.5 tabular-nums">
              {formatBytes(job.sourceBytes)}
              <ArrowRightIcon aria-label="to" className="text-kumo-subtle" />
              {formatBytes(job.outputBytes)}
            </span>
          }
        >
          Finished {formatTimestamp(job.finishedAt)}
        </ProgressText>
      )

    case 'failed':
      return (
        <div className="text-sm">
          <p
            className="line-clamp-3 text-kumo-danger wrap-anywhere"
            title={job.error ?? undefined}
          >
            {formatShortError(job.error ?? 'The repair stopped unexpectedly.')}
          </p>
          <p className="mt-0.5 text-kumo-subtle">Original kept for retry</p>
        </div>
      )

    case 'cancelled':
      return (
        <ProgressText title="No output written">
          Stopped {formatTimestamp(job.finishedAt)}
        </ProgressText>
      )
  }
}

function ProgressText({
  title,
  children,
}: {
  title: ReactNode
  children: ReactNode
}) {
  return (
    <div>
      <div>{title}</div>
      <p className="mt-0.5 text-sm text-kumo-subtle tabular-nums">{children}</p>
    </div>
  )
}

function JobActions({
  job,
  busyAction,
  onAction,
  onPreview,
}: {
  job: Job
  busyAction: JobAction | undefined
  onAction: (action: JobAction) => void
  onPreview: () => void
}) {
  const busy = busyAction !== undefined

  if (
    job.status !== 'completed' &&
    job.status !== 'failed' &&
    job.status !== 'cancelled'
  ) {
    return (
      <Button
        variant="secondary-destructive"
        icon={XIcon}
        loading={busyAction === 'cancel'}
        aria-label={`Cancel ${job.filename}`}
        onClick={() => onAction('cancel')}
      >
        Cancel
      </Button>
    )
  }

  return (
    <>
      {job.status === 'completed' ? (
        <>
          <Button
            shape="square"
            icon={PlayIcon}
            aria-label={`Preview ${job.filename}`}
            title="Preview"
            onClick={onPreview}
          />
          <LinkButton
            variant="secondary"
            icon={DownloadSimpleIcon}
            href={getJobFileUrl(job.id, true)}
            download
            aria-label={`Download the fixed ${job.filename}`}
            title="Download fixed MP4"
          >
            <span className="lg:max-xl:hidden">Download</span>
          </LinkButton>
        </>
      ) : (
        <Button
          icon={ArrowClockwiseIcon}
          loading={busyAction === 'retry'}
          disabled={busy}
          aria-label={`Retry ${job.filename}`}
          title="Retry"
          onClick={() => onAction('retry')}
        >
          <span className="lg:max-xl:hidden">Retry</span>
        </Button>
      )}
      <Button
        variant="secondary-destructive"
        shape="square"
        icon={TrashIcon}
        loading={busyAction === 'delete'}
        disabled={busy}
        aria-label={`Delete ${job.filename} and its files`}
        title="Delete job and files"
        onClick={() => onAction('delete')}
      />
    </>
  )
}
