import { Badge, Button, Meter } from '@cloudflare/kumo'
import { XIcon } from '@phosphor-icons/react'

import type { PendingUpload } from '#/hooks/use-repair-bench'
import { formatBytes } from '#/lib/format'

export function UploadStrip({
  uploads,
  onDismiss,
}: {
  uploads: PendingUpload[]
  onDismiss: (id: string) => void
}) {
  return (
    <section
      aria-labelledby="uploads-heading"
      className="overflow-hidden rounded-xl bg-kumo-base shadow-sm ring-1 ring-kumo-line"
    >
      <h2
        id="uploads-heading"
        className="border-b border-kumo-hairline bg-kumo-elevated px-4 py-2 text-sm font-medium text-kumo-subtle sm:px-6"
      >
        Adding to the board
      </h2>
      <ul>
        {uploads.map((upload) => (
          <UploadRow
            key={upload.id}
            upload={upload}
            onDismiss={() => onDismiss(upload.id)}
          />
        ))}
      </ul>
    </section>
  )
}

function UploadRow({
  upload,
  onDismiss,
}: {
  upload: PendingUpload
  onDismiss: () => void
}) {
  const { filename, sizeBytes, status, error } = upload
  // XHR counts request overhead too, so loaded can pass the file size.
  const loaded = Math.min(upload.loadedBytes, sizeBytes)
  const percent = sizeBytes > 0 ? Math.floor((loaded / sizeBytes) * 100) : 0
  const dismissLabel =
    status === 'failed' ? `Dismiss ${filename}` : `Cancel upload of ${filename}`

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-3 border-t border-kumo-hairline px-4 py-3 first:border-t-0 sm:px-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto]">
      <div className="min-w-0">
        <p className="truncate font-medium" title={filename}>
          {filename}
        </p>
        <p className="text-sm text-kumo-subtle tabular-nums">
          {status === 'uploading'
            ? `${formatBytes(loaded)} of ${formatBytes(sizeBytes)}`
            : formatBytes(sizeBytes)}
        </p>
      </div>

      <div className="min-w-0 max-md:col-span-2 max-md:row-start-2">
        {status === 'uploading' && (
          <Meter
            role="progressbar"
            label={percent === 100 ? 'Saving' : 'Uploading'}
            value={percent}
            customValue={`${percent}%`}
            className="gap-1.5"
            indicatorClassName="motion-reduce:transition-none"
          />
        )}
        {status === 'waiting' && (
          <Badge variant="neutral" appearance="dot">
            Waiting
          </Badge>
        )}
        {status === 'failed' && (
          <div className="grid gap-1">
            <Badge variant="error" appearance="dot">
              Failed
            </Badge>
            <p role="alert" className="text-sm text-kumo-danger wrap-anywhere">
              {error} Add the file again to retry.
            </p>
          </div>
        )}
      </div>

      <Button
        variant="ghost"
        shape="square"
        icon={XIcon}
        aria-label={dismissLabel}
        title={status === 'failed' ? 'Dismiss' : 'Cancel upload'}
        onClick={onDismiss}
      />
    </li>
  )
}
