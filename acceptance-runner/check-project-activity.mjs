import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const markers = [
  'Build Project Pulse timeline MVP',
  'Resolve reviewer disagreement',
  'Build Review Queue foundation',
  'Polish Project Pulse summaries',
  'devcrew.review-queue.demo',
  'github.com/Guan21/cc-orca/pull/',
  'Commit abc1234',
  'projectPulseDemoEvents',
  'createReviewQueueDemoEvents',
  'createReviewQueueDemoDisagreementSignals'
]
const dir = join('out', 'renderer', 'assets')
const chunks = readdirSync(dir).filter((file) => file.endsWith('.js'))
assert(chunks.length > 0)
for (const file of chunks) {
  const content = readFileSync(join(dir, file), 'utf8')
  assert(!markers.some((marker) => content.includes(marker)), 'Unexpected activity sample in bundle')
}
console.log('Activity sample scan passed for %d chunks', chunks.length)
