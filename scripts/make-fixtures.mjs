#!/usr/bin/env node
/**
 * make-fixtures.mjs — deterministic test fixture generator for Video Fixer.
 *
 * Generates, into a target directory (default /tmp/opencode/video-fixer-fixtures):
 *   good.mp4            12s H.264/AAC, honest header (reported ~12s, scanned ~12s)
 *   broken-duration.mp4 same bytes as good.mp4 but mvhd/mdhd durations patched to 3s
 *                       so ffprobe reports ~3s while packets still run ~12s.
 *   video-only.mp4      12s H.264, no audio stream
 *   tiny-6s.mp4         6s H.264/AAC (short, for queue/cancel/retry tests)
 *   not-a-video.mp4     deterministic garbage bytes (fails ffprobe)
 *
 * The MP4 header patching reuses the validated approach that produced
 * /tmp/opencode/vf-exp/broken.mp4: rewrite the 32-bit (or 64-bit) `duration`
 * field of the `mvhd` and every `mdhd` box to `targetSeconds * timescale`,
 * and the `tkhd` duration (in movie timescale) when it is non-zero. Leaving
 * tkhd at 0 (ffmpeg writes 0 and relies on the elst edit list) is intentional
 * and matches the validated artifact.
 *
 * Usage:
 *   node scripts/make-fixtures.mjs [targetDir] [--target-seconds=3]
 *
 * Env overrides: FFMPEG_PATH, FFPROBE_PATH.
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, writeFile, copyFile, readFile } from 'node:fs/promises'
import path from 'node:path'

const execFileAsync = promisify(execFile)

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg'
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe'

// --- CLI parsing -----------------------------------------------------------
const args = process.argv.slice(2)
let targetDir = '/tmp/opencode/video-fixer-fixtures'
let targetSeconds = 3
for (const arg of args) {
  if (arg === '--help' || arg === '-h') {
    console.log(usage())
    process.exit(0)
  } else if (arg.startsWith('--target-seconds=')) {
    targetSeconds = Number(arg.slice('--target-seconds='.length))
  } else if (!arg.startsWith('-')) {
    targetDir = arg
  }
}
if (!Number.isFinite(targetSeconds) || targetSeconds <= 0) {
  console.error(`Invalid --target-seconds: ${targetSeconds}`)
  process.exit(1)
}

function usage() {
  return `Usage: node scripts/make-fixtures.mjs [targetDir] [--target-seconds=3]\n` +
    `Env: FFMPEG_PATH, FFPROBE_PATH\n` +
    `Default targetDir: ${targetDir}`
}

// --- process helpers -------------------------------------------------------
async function run(bin, args) {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      maxBuffer: 128 * 1024 * 1024,
    })
    return { code: 0, stdout, stderr }
  } catch (error) {
    return {
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? String(error),
    }
  }
}

async function assertTool(bin, label) {
  const result = await run(bin, ['-version'])
  if (result.code !== 0) {
    console.error(`✗ ${label} not runnable ("${bin}"): ${result.stderr.split('\n')[0]}`)
    process.exit(1)
  }
  return result.stdout.split('\n')[0]
}

async function probe(filePath) {
  const result = await run(FFPROBE, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath,
  ])
  if (result.code !== 0) return null
  try {
    return JSON.parse(result.stdout)
  } catch {
    return null
  }
}

/** Reported duration matching the backend's precedence: format → video → audio. */
function reportedDuration(data) {
  if (!data) return null
  const fmt = data.format ?? {}
  const streams = Array.isArray(data.streams) ? data.streams : []
  const video = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1)
  const audio = streams.find((s) => s.codec_type === 'audio')
  const pick = (value) => {
    const number = Number(value)
    return Number.isFinite(number) && number > 0 ? number : null
  }
  return pick(fmt.duration) ?? pick(video?.duration) ?? pick(audio?.duration)
}

/** Max(pts + duration) across video packets — where the content really ends. */
async function scanMaxEnd(filePath) {
  const result = await run(FFPROBE, [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'packet=pts_time,duration_time', '-of', 'csv=p=0',
    filePath,
  ])
  if (result.code !== 0) return null
  let end = 0
  for (const line of result.stdout.split('\n')) {
    if (!line.trim()) continue
    const [ptsText, durText] = line.split(',')
    const pts = Number.parseFloat(ptsText ?? '')
    if (!(pts >= 0) || !Number.isFinite(pts)) continue
    const dur = Number.parseFloat(durText ?? '')
    const durEnd = Number.isFinite(dur) && dur > 0 ? dur : 0
    end = Math.max(end, pts + durEnd)
  }
  return end > 0 ? end : null
}

// --- MP4 duration patching -------------------------------------------------
function patchMp4Duration(buf, seconds) {
  const u32 = (o) => buf.readUInt32BE(o)
  const u64 = (o) => Number(buf.readBigUInt64BE(o))
  const patches = []
  let movieTimescale = null

  function walk(start, end) {
    let offset = start
    while (offset + 8 <= end) {
      const size = u32(offset)
      const type = buf.toString('ascii', offset + 4, offset + 8)
      let headerSize = 8
      let boxSize = size
      if (size === 1) {
        boxSize = u64(offset + 8)
        headerSize = 16
      } else if (size === 0) {
        boxSize = end - offset
      }
      if (boxSize < headerSize || boxSize > end - offset) break
      const payload = offset + headerSize

      if (type === 'mvhd' || type === 'mdhd') {
        const version = buf.readUInt8(payload)
        if (version === 0) {
          const timescale = buf.readUInt32BE(payload + 12)
          const durOffset = payload + 16
          if (buf.readUInt32BE(durOffset) > 0) {
            patches.push({ offset: durOffset, is64: false, value: Math.round(seconds * timescale) })
          }
          if (type === 'mvhd') movieTimescale = timescale
        } else if (version === 1) {
          const timescale = buf.readUInt32BE(payload + 20)
          const durOffset = payload + 24
          if (u64(durOffset) > 0) {
            patches.push({ offset: durOffset, is64: true, value: Math.round(seconds * timescale) })
          }
          if (type === 'mvhd') movieTimescale = timescale
        }
      } else if (type === 'tkhd') {
        // tkhd duration is in movie timescale; only patch when non-zero
        // (ffmpeg writes 0 and delegates the real duration to the elst list).
        const version = buf.readUInt8(payload)
        if (version === 0) {
          const durOffset = payload + 20
          if (buf.readUInt32BE(durOffset) > 0 && movieTimescale) {
            patches.push({ offset: durOffset, is64: false, value: Math.round(seconds * movieTimescale) })
          }
        } else if (version === 1) {
          const durOffset = payload + 28
          if (u64(durOffset) > 0 && movieTimescale) {
            patches.push({ offset: durOffset, is64: true, value: Math.round(seconds * movieTimescale) })
          }
        }
      }

      if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'udta'].includes(type)) {
        walk(payload, offset + boxSize)
      }
      offset += boxSize
    }
  }

  walk(0, buf.length)

  for (const patch of patches) {
    if (patch.is64) buf.writeBigUInt64BE(BigInt(patch.value), patch.offset)
    else buf.writeUInt32BE(patch.value >>> 0, patch.offset)
  }
  return patches.length
}

// --- ffmpeg generation -----------------------------------------------------
async function generateVideo(outPath, { duration, width, height, rate, withAudio }) {
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=${width}x${height}:rate=${rate}:duration=${duration}`,
  ]
  if (withAudio) {
    args.push('-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${duration}`)
  }
  args.push(
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    ...(withAudio ? ['-c:a', 'aac', '-b:a', '128k'] : []),
    '-t', String(duration),
    '-movflags', '+faststart',
    outPath,
  )
  const result = await run(FFMPEG, args)
  if (result.code !== 0) {
    throw new Error(`ffmpeg failed generating ${path.basename(outPath)}:\n${result.stderr}`)
  }
}

function garbageBytes(length = 4096) {
  const buf = Buffer.alloc(length)
  for (let i = 0; i < length; i++) buf[i] = (i * 31 + 7) & 0xff
  return buf
}

function describeStreams(data) {
  if (!data) return 'n/a'
  const streams = Array.isArray(data.streams) ? data.streams : []
  return streams
    .map((s) => `${s.codec_type}:${s.codec_name ?? '?'}`)
    .join(', ') || '(no streams)'
}

const near = (actual, expected, tolerance) =>
  typeof actual === 'number' && Math.abs(actual - expected) <= tolerance

// --- main ------------------------------------------------------------------
async function main() {
  await mkdir(targetDir, { recursive: true })

  console.log(`ffmpeg : ${await assertTool(FFMPEG, 'ffmpeg')}`)
  console.log(`ffprobe: ${await assertTool(FFPROBE, 'ffprobe')}`)
  console.log(`target : ${targetDir}`)
  console.log(`patch  : header durations → ${targetSeconds}s\n`)

  const good = path.join(targetDir, 'good.mp4')
  const broken = path.join(targetDir, 'broken-duration.mp4')
  const videoOnly = path.join(targetDir, 'video-only.mp4')
  const tiny = path.join(targetDir, 'tiny-6s.mp4')
  const notVideo = path.join(targetDir, 'not-a-video.mp4')

  // 1. good.mp4 (master 12s)
  console.log('· generating good.mp4 (12s H.264/AAC)…')
  await generateVideo(good, { duration: 12, width: 640, height: 360, rate: 25, withAudio: true })

  // 2. broken-duration.mp4 = good.mp4 with patched header durations
  console.log('· deriving broken-duration.mp4 from good.mp4…')
  await copyFile(good, broken)
  const brokenBuf = await readFile(broken)
  const patchCount = patchMp4Duration(brokenBuf, targetSeconds)
  await writeFile(broken, brokenBuf)
  console.log(`  patched ${patchCount} duration field(s) (mvhd/mdhd/tkhd)`)

  // 3. video-only.mp4
  console.log('· generating video-only.mp4 (12s, no audio)…')
  await generateVideo(videoOnly, { duration: 12, width: 640, height: 360, rate: 25, withAudio: false })

  // 4. tiny-6s.mp4
  console.log('· generating tiny-6s.mp4 (6s H.264/AAC)…')
  await generateVideo(tiny, { duration: 6, width: 320, height: 240, rate: 25, withAudio: true })

  // 5. not-a-video.mp4
  console.log('· writing not-a-video.mp4 (deterministic garbage)…')
  await writeFile(notVideo, garbageBytes())

  // ---- probe & report ----
  console.log('\n=== fixtures ===')
  const files = [
    { name: 'good.mp4', file: good },
    { name: 'broken-duration.mp4', file: broken },
    { name: 'video-only.mp4', file: videoOnly },
    { name: 'tiny-6s.mp4', file: tiny },
    { name: 'not-a-video.mp4', file: notVideo },
  ]
  for (const { name, file } of files) {
    const data = await probe(file)
    const reported = reportedDuration(data)
    const scanned = await scanMaxEnd(file)
    const size = data?.format?.size
    console.log(
      `${name.padEnd(20)} reported=${reported === null ? 'null' : `${reported.toFixed(3)}s`}  ` +
      `scanned=${scanned === null ? 'null' : `${scanned.toFixed(3)}s`}  ` +
      `streams=[${describeStreams(data)}]  size=${size ?? '?'}`,
    )
    console.log(`  ${file}`)
  }

  // ---- verify broken-duration.mp4 ----
  console.log('\n=== verify broken-duration.mp4 ===')
  const brokenData = await probe(broken)
  const reported = reportedDuration(brokenData)
  const scanned = await scanMaxEnd(broken)

  let ok = true
  if (!near(reported, targetSeconds, 0.1)) {
    console.error(`✗ reported duration should be ~${targetSeconds}s, got ${reported}`)
    ok = false
  } else {
    console.log(`✓ ffprobe reports ~${targetSeconds}s (got ${reported.toFixed(3)}s)`)
  }
  if (!near(scanned, 12, 0.5)) {
    console.error(`✗ packet scan max pts+dur should be ~12s, got ${scanned}`)
    ok = false
  } else {
    console.log(`✓ packet scan max pts+dur ~12s (got ${scanned.toFixed(3)}s)`)
  }

  if (!ok) process.exit(1)
  console.log('\n✓ fixtures ready in ' + targetDir)
}

main().catch((error) => {
  console.error(`\n✗ ${error.message}`)
  process.exit(1)
})
