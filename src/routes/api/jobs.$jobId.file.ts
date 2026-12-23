import { createFileRoute } from '@tanstack/react-router'
import { handle, serveOutput } from '../../server/http.ts'

export const Route = createFileRoute('/api/jobs/$jobId/file')({
  server: {
    handlers: {
      GET: ({ request, params }) => handle(request, () => serveOutput(request, params.jobId)),
      HEAD: ({ request, params }) => handle(request, () => serveOutput(request, params.jobId)),
    },
  },
})
