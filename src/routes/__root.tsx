import { Toasty } from '@cloudflare/kumo'
import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router'

import { THEME_INIT_SCRIPT } from '#/components/theme-toggle'
import appCss from '../styles.css?url'

const FAVICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" rx="7" fill="#1f1f1f"/><g fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M12.5 6.5H7.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2H10"/><path d="M15.5 21.5h5a2 2 0 0 0 2-2v-11a2 2 0 0 0-2-2H18"/><path d="M16.5 5l-5 18"/></g></svg>',
)}`

export const Route = createRootRoute({
  head: () => ({
    meta: [
      {
        charSet: 'utf-8',
      },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1',
      },
      {
        title: 'Video Fixer — local video repair bench',
      },
      {
        name: 'description',
        content:
          'Recode videos with broken durations into clean MP4 files on your own machine, with the header and real content length shown for every job.',
      },
    ],
    links: [
      {
        rel: 'icon',
        href: FAVICON,
      },
      {
        rel: 'stylesheet',
        href: appCss,
      },
    ],
  }),
  shellComponent: RootDocument,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    // The init script may set data-mode before React hydrates.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <HeadContent />
      </head>
      <body>
        <Toasty>
          <div className="isolate min-h-dvh">{children}</div>
        </Toasty>

        <Scripts />
      </body>
    </html>
  )
}
