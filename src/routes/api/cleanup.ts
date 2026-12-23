import { createFileRoute } from '@tanstack/react-router'
import { handle, json } from '../../server/http.ts'
import { getQueue } from '../../server/queue.ts'

export const Route = createFileRoute('/api/cleanup')({
  server: {
    handlers: {
      POST: ({ request }) => handle(request, () => json(getQueue().cleanup())),
    },
  },
})
