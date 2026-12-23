import { createFileRoute } from '@tanstack/react-router'
import { handle, json, systemInfo } from '../../server/http.ts'

export const Route = createFileRoute('/api/system')({
  server: {
    handlers: {
      GET: ({ request }) => handle(request, async () => json(await systemInfo())),
    },
  },
})
