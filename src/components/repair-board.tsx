import { useLayoutEffect, useRef, useState } from 'react'
import { Button, Empty, SkeletonLine, Tabs, cn } from '@cloudflare/kumo'
import { FilmStripIcon } from '@phosphor-icons/react'

import type { JobAction } from '#/hooks/use-repair-bench'
import { isTerminalStatus } from '#/lib/types'
import type { Job } from '#/lib/types'
import { BOARD_GRID, JobRow, ROW_GRID } from './job-row'

const FILTERS = {
  all: { label: 'All', matches: () => true },
  active: {
    label: 'Active',
    matches: (job: Job) => !isTerminalStatus(job.status),
  },
  done: { label: 'Done', matches: (job: Job) => job.status === 'completed' },
  issues: {
    label: 'Issues',
    matches: (job: Job) =>
      job.status === 'failed' || job.status === 'cancelled',
  },
} as const

type Filter = keyof typeof FILTERS
const FILTER_KEYS = Object.keys(FILTERS) as Filter[]

/** Slides rows to their new place when the board order changes. */
function useRowReorder(order: string) {
  const listRef = useRef<HTMLUListElement>(null)
  const tops = useRef(new Map<string, number>())
  const lastOrder = useRef(order)

  useLayoutEffect(() => {
    const reordered = lastOrder.current !== order
    lastOrder.current = order
    const animate =
      reordered && !matchMedia('(prefers-reduced-motion: reduce)').matches

    const next = new Map<string, number>()
    for (const row of listRef.current?.children ?? []) {
      if (!(row instanceof HTMLElement) || !row.dataset.jobId) continue
      const top = row.offsetTop
      const previous = tops.current.get(row.dataset.jobId)
      next.set(row.dataset.jobId, top)
      if (animate && previous !== undefined && previous !== top) {
        row.animate(
          [
            { transform: `translateY(${previous - top}px)` },
            { transform: 'none' },
          ],
          { duration: 240, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
        )
      }
    }
    tops.current = next
  })

  return listRef
}

export function RepairBoard({
  jobs,
  loadFailed,
  busyJobs,
  onAction,
  onPreview,
}: {
  jobs: Job[] | null
  loadFailed: boolean
  busyJobs: Record<string, JobAction>
  onAction: (job: Job, action: JobAction) => Promise<void>
  onPreview: (job: Job) => void
}) {
  const [filter, setFilter] = useState<Filter>('all')
  const headingRef = useRef<HTMLHeadingElement>(null)
  const visible = jobs?.filter(FILTERS[filter].matches) ?? []
  const listRef = useRowReorder(visible.map((job) => job.id).join())

  const handleAction = async (job: Job, action: JobAction) => {
    await onAction(job, action)
    // The row that held focus may be gone; keep keyboard users on the board.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        headingRef.current?.focus({ preventScroll: true })
      }
    })
  }

  return (
    <section aria-labelledby="board-heading" className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="grid gap-1">
          <h2
            id="board-heading"
            ref={headingRef}
            tabIndex={-1}
            className="text-xl font-semibold outline-none"
          >
            Repair board
          </h2>
          <p className="text-pretty text-kumo-subtle">
            Header duration on the left, what the file really holds on the
            right.
          </p>
        </div>
        <Tabs
          aria-label="Filter jobs"
          className="max-w-full"
          value={filter}
          onValueChange={(value) => setFilter(value as Filter)}
          tabs={FILTER_KEYS.map((key) => ({
            value: key,
            label: (
              <>
                {FILTERS[key].label}
                <span className="ml-1.5 font-normal text-kumo-subtle tabular-nums">
                  {jobs?.filter(FILTERS[key].matches).length ?? '–'}
                </span>
              </>
            ),
          }))}
        />
      </div>

      <div
        aria-busy={jobs === null && !loadFailed}
        className="overflow-hidden rounded-xl bg-kumo-base shadow-sm ring-1 ring-kumo-line"
      >
        {jobs === null ? (
          loadFailed ? (
            <p className="px-6 py-12 text-center text-kumo-subtle">
              The board appears here once the local server answers.
            </p>
          ) : (
            <>
              <ColumnHeader />
              <BoardSkeleton />
            </>
          )
        ) : jobs.length === 0 ? (
          <Empty
            size="sm"
            className="rounded-none border-0"
            icon={
              <FilmStripIcon size={40} className="text-kumo-subtle" />
            }
            title="The board is clear"
            description="Drop a broken video above. It lands here with its header duration and what the packets really hold."
          />
        ) : visible.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-6 py-12 text-kumo-subtle">
            <p>No jobs match this filter.</p>
            <Button variant="ghost" onClick={() => setFilter('all')}>
              Show all jobs
            </Button>
          </div>
        ) : (
          <>
            <ColumnHeader />
            <ul ref={listRef} className="relative">
              {visible.map((job) => (
                <JobRow
                  key={job.id}
                  job={job}
                  busyAction={busyJobs[job.id]}
                  onAction={(action) => void handleAction(job, action)}
                  onPreview={() => onPreview(job)}
                />
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  )
}

/** Visual only: each row already names its own values. */
function ColumnHeader() {
  return (
    <div
      aria-hidden="true"
      className={cn(
        BOARD_GRID,
        'hidden border-b border-kumo-hairline bg-kumo-elevated px-6 py-2 text-sm font-medium text-kumo-subtle lg:grid',
      )}
    >
      <span>Job</span>
      <span>Duration</span>
      <span>Status</span>
      <span>Progress</span>
      <span className="text-right">Actions</span>
    </div>
  )
}

/** Fixed whole-number sizes: SkeletonLine randomises, which breaks hydration. */
function Bone({ width }: { width: number }) {
  return (
    <SkeletonLine
      minWidth={width}
      maxWidth={width}
      minDuration={1.5}
      maxDuration={1.5}
      minDelay={0}
      maxDelay={0}
    />
  )
}

function BoardSkeleton() {
  return (
    <div>
      <span className="sr-only">Loading jobs</span>
      {[72, 54].map((width) => (
        <div
          key={width}
          aria-hidden="true"
          className={cn(
            ROW_GRID,
            'border-t border-kumo-hairline first-of-type:border-t-0',
          )}
        >
          {[width, 60, 70, 80].map((boneWidth, index) => (
            <div
              key={index}
              className="grid min-h-16 content-center gap-3 max-lg:col-span-2 max-lg:min-h-8 md:max-lg:col-span-1"
            >
              <Bone width={boneWidth} />
              <Bone width={Math.round(boneWidth * 0.6)} />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
