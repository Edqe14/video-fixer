// node --test tests/backend-server.test.ts
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const root = mkdtempSync(path.join(tmpdir(), 'vf-backend-'))
after(() => rmSync(root, { recursive: true, force: true }))

// Fake tools: ffprobe reports a 3s header over 12s of packets, ffmpeg fails and echoes its input path.
const fake = (name: string, body: string) => {
  const file = path.join(root, name)
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}
process.env.STORAGE_DIR = root
process.env.FFPROBE_PATH = fake(
  'ffprobe',
  `case "$*" in *packet=*) echo 11.9,0.1 ;; *) echo '{"format":{"duration":"3"},"streams":[{"codec_type":"video"}]}' ;; esac`,
)
process.env.FFMPEG_PATH = fake('ffmpeg', `for a; do [ "$p" = -i ] && echo "$a: boom" >&2; p=$a; done; exit 1`)

const interrupted = '11111111-1111-4111-8111-111111111111'
const waiting = '22222222-2222-4222-8222-222222222222'
mkdirSync(path.join(root, 'uploads', waiting), { recursive: true })
writeFileSync(path.join(root, 'uploads', waiting, 'source.mp4'), 'x')
const record = { filename: 'a.mp4', createdAt: '2026-01-01T00:00:00.000Z' }
writeFileSync(
  path.join(root, 'jobs.json'),
  JSON.stringify({
    jobs: [
      { ...record, id: interrupted, sequence: 4, status: 'processing' },
      { ...record, id: waiting, sequence: 5, status: 'queued' },
      { ...record, id: '../../etc', sequence: 6, status: 'completed' },
    ],
  }),
)

const { cleanFilename, parseRange } = await import('../src/server/http.ts')
const { getQueue, buildEvidence } = await import('../src/server/queue.ts')
const { findSignificantZeroRun } = await import('../src/server/ffmpeg.ts')

test('ranges', () => {
  assert.deepEqual(parseRange('bytes=-5', 10), { start: 5, end: 9 })
  assert.deepEqual(parseRange('bytes=2-99', 10), { start: 2, end: 9 })
  for (const bad of ['bytes=10-', 'bytes=5-2', 'bytes=-0', 'bytes=-', 'bytes=0-1,3-4']) {
    assert.equal(parseRange(bad, 10), null, bad)
  }
})

test('filenames lose paths and control characters', () => {
  assert.equal(cleanFilename('../..\\x/e\u0000vil.MP4'), 'evil.MP4')
  assert.throws(() => cleanFilename('..'), { status: 415 })
})

test('duration evidence', () => {
  assert.equal(buildEvidence(3, 12).broken, true)
  assert.equal(buildEvidence(null, 12).broken, true)
  assert.equal(buildEvidence(12, 12.5).broken, false)
  assert.equal(buildEvidence(12, null).broken, false)
})

test('zero-filled payload is found with exact boundaries', async () => {
  const data = Buffer.alloc(100 * 1024 + 2.5 * 1024 * 1024 + 77 * 1024, 0xab)
  const hole = 100 * 1024
  data.fill(0, hole, hole + 2.5 * 1024 * 1024)
  const spoil = path.join(root, 'zero-hole.bin')
  writeFileSync(spoil, data)
  assert.deepEqual(await findSignificantZeroRun(spoil), {
    start: hole,
    length: 2.5 * 1024 * 1024,
  })
  // A short run of zeros is normal in media containers and must not trip it.
  const short = path.join(root, 'short-zero.bin')
  writeFileSync(short, Buffer.alloc(1024 * 1024, 0))
  assert.equal(await findSignificantZeroRun(short), null)
})

test('restart recovery, queued resume, clean failure text', async () => {
  const queue = getQueue()
  assert.match(queue.get(interrupted).error!, /Interrupted by server restart/)
  assert.equal(queue.list().jobs.length, 2, 'record with a path-like id is dropped')
  while (queue.get(waiting).status !== 'failed') await sleep(20)
  assert.equal(queue.get(waiting).error, 'ffmpeg could not recode this file: the source file: boom')
  assert.equal(queue.get(waiting).evidence!.broken, true)
  assert.equal(JSON.parse(readFileSync(path.join(root, 'jobs.json'), 'utf8')).nextSequence, 6)
})
