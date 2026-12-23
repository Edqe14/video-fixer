import { createFileRoute } from '@tanstack/react-router'
import { handle, json } from '../../server/http.ts'
import { getQueue } from '../../server/queue.ts'

export const Route = createFileRoute('/api/jobs/$jobId/cancel')({
  server: {
    handlers: {
      POST: ({ request, params }) => handle(request, async () => json({ job: await getQueue().cancel(params.jobId) })),
    },
  },
})
