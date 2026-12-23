import { cn } from '@cloudflare/kumo'

import { formatBytes } from '#/lib/format'
import type { SystemInfo } from '#/lib/types'
import { ThemeToggle } from './theme-toggle'

/** One film frame, cut and spliced back together. */
function BrandMark() {
  return (
    <svg
      viewBox="0 0 28 28"
      className="size-7 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 5H5.5A2.5 2.5 0 0 0 3 7.5v13A2.5 2.5 0 0 0 5.5 23h3" />
      <path d="M16 23h6.5a2.5 2.5 0 0 0 2.5-2.5v-13A2.5 2.5 0 0 0 22.5 5h-3" />
      <path d="M17 3l-6 22" />
      <path d="M7 9.5v.01M7 14v.01M7 18.5v.01M21 9.5v.01M21 14v.01M21 18.5v.01" />
    </svg>
  )
}

function engineStatus(system: SystemInfo | null, disconnected: boolean) {
  if (disconnected) return { label: 'No connection', dot: 'bg-kumo-danger' }
  if (!system) return { label: 'Checking engine', dot: 'bg-kumo-fill' }
  return system.toolsReady
    ? { label: 'ffmpeg ready', dot: 'bg-kumo-success' }
    : { label: 'Engine offline', dot: 'bg-kumo-danger' }
}

export function TopBar({
  system,
  disconnected,
}: {
  system: SystemInfo | null
  disconnected: boolean
}) {
  const engine = engineStatus(system, disconnected)

  return (
    // data-mode pins the bar to Kumo's dark tokens, so it stays dark in both
    // themes and the Kumo controls inside it keep their own contrast.
    <header
      data-mode="dark"
      className="sticky top-0 z-10 border-b border-kumo-line bg-kumo-elevated text-kumo-default"
    >
      <div className="mx-auto flex h-14 max-w-[1240px] items-center gap-3 px-4 sm:px-6">
        <BrandMark />
        <div className="flex min-w-0 items-baseline gap-3">
          <h1 className="text-[18px] font-semibold whitespace-nowrap">
            Video Fixer
          </h1>
          <p className="hidden text-kumo-subtle md:block">Local repair bench</p>
        </div>

        <div className="ml-auto flex items-center gap-2 sm:gap-4">
          {system && (
            <a
              href="#storage"
              className="hidden rounded-sm text-kumo-subtle tabular-nums outline-none hover:text-kumo-default focus-visible:ring-2 focus-visible:ring-kumo-focus sm:block"
            >
              {formatBytes(system.storage.usedBytes)} in storage
            </a>
          )}
          <span className="flex items-center gap-2 rounded-full px-2.5 py-1 whitespace-nowrap ring-1 ring-kumo-line">
            <span
              aria-hidden="true"
              className={cn('size-2 rounded-full', engine.dot)}
            />
            {engine.label}
          </span>
          <ThemeToggle />
        </div>
      </div>
    </header>
  )
}
