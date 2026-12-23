import { useState } from 'react'
import { Button, LayerDialog } from '@cloudflare/kumo'
import { HardDriveIcon, TrashIcon } from '@phosphor-icons/react'

import { formatBytes, pluralize } from '#/lib/format'
import { isTerminalStatus } from '#/lib/types'
import type { Job, SystemInfo } from '#/lib/types'

export function StorageStrip({
  jobs,
  system,
  cleaning,
  onCleanUp,
}: {
  jobs: Job[] | null
  system: SystemInfo | null
  cleaning: boolean
  onCleanUp: () => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const finished = jobs?.filter((job) => isTerminalStatus(job.status)) ?? []
  const kept = (jobs?.length ?? 0) - finished.length
  const freeable = finished.reduce(
    (total, job) => total + job.sourceBytes + (job.outputBytes ?? 0),
    0,
  )
  const directory = system?.storage.directory
  const facts = system && [
    `${formatBytes(system.storage.usedBytes)} used`,
    pluralize(finished.length, 'finished job'),
    system.storage.freeBytes !== null &&
      `${formatBytes(system.storage.freeBytes)} free on disk`,
  ]

  return (
    <section
      id="storage"
      aria-labelledby="storage-heading"
      className="flex scroll-mt-20 flex-wrap items-center sm:flex-nowrap justify-between gap-x-6 gap-y-4 border-t border-kumo-line pt-5"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <span className="flex h-lh items-center text-kumo-subtle">
          <HardDriveIcon size={18} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 id="storage-heading" className="font-medium">
            Stored in{' '}
            <code className="font-mono text-[0.9em] font-normal wrap-anywhere">
              {displayDirectory(directory)}
            </code>
          </h2>
          <p className="text-sm text-pretty text-kumo-subtle tabular-nums">
            {facts && `${facts.filter(Boolean).join(' · ')}. `}
            Nothing is deleted automatically.
          </p>
        </div>
      </div>

      <Button
        variant="secondary-destructive"
        icon={TrashIcon}
        disabled={finished.length === 0}
        title={
          finished.length === 0 ? 'There are no finished jobs yet' : undefined
        }
        onClick={() => setOpen(true)}
      >
        Clean up finished
      </Button>

      <LayerDialog.Root
        open={open}
        onOpenChange={setOpen}
        dismissDisabled={cleaning}
      >
        <LayerDialog.Content size="sm">
          <LayerDialog.Title>Clean up finished jobs?</LayerDialog.Title>
          <LayerDialog.Description>
            This removes {pluralize(finished.length, 'finished job')}, including
            originals and fixed MP4s, from {displayDirectory(directory)}. It
            cannot be undone.
          </LayerDialog.Description>
          <LayerDialog.Body>
            <p className="tabular-nums">
              About {formatBytes(freeable)} will be freed.
            </p>
            <p className="mt-1 text-kumo-subtle">
              {kept > 0
                ? `${pluralize(kept, 'unfinished job stays', 'unfinished jobs stay')} on the board.`
                : 'Download anything you want to keep first.'}
            </p>
          </LayerDialog.Body>
          <LayerDialog.Actions dismissLabel="Keep files">
            <LayerDialog.Action
              variant="destructive"
              loading={cleaning}
              disabled={finished.length === 0}
              onClick={async () => {
                if (await onCleanUp()) setOpen(false)
              }}
            >
              Clean up finished
            </LayerDialog.Action>
          </LayerDialog.Actions>
        </LayerDialog.Content>
      </LayerDialog.Root>
    </section>
  )
}

function displayDirectory(directory = 'storage'): string {
  return /^[./]/.test(directory) ? directory : `./${directory}`
}
