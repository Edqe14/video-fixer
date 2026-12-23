import { createFileRoute } from '@tanstack/react-router'
import { handle, json, upload } from '../../server/http.ts'
import { getQueue } from '../../server/queue.ts'

export const Route = createFileRoute('/api/jobs')({
  server: {
    handlers: {
      GET: ({ request }) => handle(request, () => json(getQueue().list())),
      POST: ({ request }) => handle(request, async () => json({ job: await upload(request) }, 201)),
    },
  },
})
