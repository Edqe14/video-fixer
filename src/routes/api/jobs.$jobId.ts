import { createFileRoute } from '@tanstack/react-router'
import { handle, json } from '../../server/http.ts'
import { getQueue } from '../../server/queue.ts'

export const Route = createFileRoute('/api/jobs/$jobId')({
  server: {
    handlers: {
      GET: ({ request, params }) => handle(request, () => json({ job: getQueue().get(params.jobId) })),
      DELETE: ({ request, params }) => handle(request, () => json(getQueue().delete(params.jobId))),
    },
  },
})
