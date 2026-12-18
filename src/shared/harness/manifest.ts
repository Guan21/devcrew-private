import { CST, isPair, isScalar, Lexer, parseDocument, visit } from 'yaml'
import { z } from 'zod'

export const MAX_HARNESS_BYTES = 64 * 1024
const MAX_TASKS = 12
const cents = z
  .number()
  .int()
  .min(1)
  .max(Math.floor(Number.MAX_SAFE_INTEGER / MAX_TASKS))
export const harnessLimits = z
  .strictObject({
    maxStarts: z.number().int().min(1).max(MAX_TASKS).optional(),
    maxMinutes: z.number().int().min(1).max(60).optional(),
    estimate: z
      .strictObject({
        maxUsdCents: cents,
        usdCentsPerStart: z.strictObject({ codex: cents.optional(), claude: cents.optional() })
      })
      .optional()
  })
  .refine((value) => Object.keys(value).length > 0)
const identifier = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/)
const prose = (max: number) =>
  z
    .string()
    .max(max)
    .refine(
      (value) =>
        Boolean(value.trim()) &&
        value.isWellFormed() &&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.replace(/\r?\n|\t/g, ''))
    )
const task = z.strictObject({
  id: identifier,
  role: z.enum(['implement', 'test', 'review']),
  agent: z.enum(['codex', 'claude']),
  spec: prose(4000),
  dependsOn: z.array(identifier).max(MAX_TASKS - 1)
})
const schema = z.strictObject({
  version: z.literal(1),
  name: prose(80).refine((name) => !/[\r\n\t]/.test(name)),
  goal: prose(2000),
  tasks: z.array(task).min(1).max(MAX_TASKS),
  limits: harnessLimits.optional(),
  repair: z
    .strictObject({
      maxRounds: z.literal([1, 2]),
      spec: prose(4000),
      retest: prose(4000)
    })
    .optional()
})
export type HarnessManifest = z.infer<typeof schema>

export function launchCeiling(manifest: HarnessManifest) {
  return manifest.tasks.length + 3 * (manifest.repair?.maxRounds ?? 0)
}

function checkLimits(manifest: HarnessManifest) {
  const { limits } = manifest
  if (!limits) {
    return
  }
  if (limits.maxStarts && limits.maxStarts > launchCeiling(manifest)) {
    throw new Error('limits.maxStarts exceeds the maximum number of workers in this workflow.')
  }
  if (limits.estimate) {
    const { maxUsdCents, usdCentsPerStart } = limits.estimate
    for (const { agent } of manifest.tasks) {
      const rate = usdCentsPerStart[agent]
      if (!rate || rate > maxUsdCents) {
        throw new Error(
          `Set a positive per-start estimate for ${agent} within the approval allowance.`
        )
      }
    }
  }
}

function markdownBlock(source: string): string {
  const lines = source.split(/\r?\n/)
  let start = -1
  let block: string | undefined
  let fence = ''
  for (const [index, line] of lines.entries()) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (!match) {
      continue
    }
    const [, marker, info] = match
    if (fence) {
      if (marker.startsWith(fence) && !info.trim()) {
        if (start >= 0) {
          block = lines.slice(start, index).join('\n')
          start = -1
        }
        fence = ''
      }
    } else {
      fence = marker
      if (marker === '```' && info.trim() === 'devcrew-harness') {
        if (block !== undefined) {
          throw new Error('Provide exactly one devcrew-harness block.')
        }
        start = index + 1
      }
    }
  }
  if (!block) {
    throw new Error('Provide one closed devcrew-harness fenced block.')
  }
  return block
}

function decode(source: string, json: boolean): unknown {
  try {
    // JSON.parse enforces JSON syntax. The YAML tree also detects duplicate JSON keys.
    if (json) {
      JSON.parse(source)
    }
    // Some tags (e.g. !<>) disappear during composition, so check tokens first.
    for (const token of new Lexer().lex(source)) {
      switch (CST.tokenType(token)) {
        case 'directive-line':
        case 'tag':
        case 'anchor':
        case 'alias':
          throw new Error('Unsupported YAML feature')
      }
    }
    const doc = parseDocument(source, {
      strict: true,
      uniqueKeys: true,
      merge: false,
      resolveKnownTags: false,
      prettyErrors: false,
      // 'silent' would discard additional documents without reporting MULTIPLE_DOCS.
      logLevel: 'error'
    })
    if (doc.errors.length || doc.warnings.length) {
      throw new Error('Invalid or ambiguous YAML')
    }
    let count = 0
    visit(doc, (_, node, path) => {
      if (
        ++count > 640 ||
        path.length > 10 ||
        (isPair(node) &&
          (!isScalar(node.key) || typeof node.key.value !== 'string' || node.key.value === '<<'))
      ) {
        throw new Error('Unsupported document structure')
      }
    })
    return doc.toJS({ maxAliasCount: 0 })
  } catch {
    throw new Error(
      'Invalid harness syntax. Use one plain JSON or YAML document with unique keys, no tags, anchors or aliases.'
    )
  }
}

function checkGraph(tasks: HarnessManifest['tasks']) {
  const byId = new Map(tasks.map((item) => [item.id, item]))
  if (byId.size !== tasks.length) {
    throw new Error('Task identifiers must be unique.')
  }
  const reviewers = tasks.filter((item) => item.role === 'review')
  if (reviewers.length !== 1 || !tasks.some((item) => item.role === 'implement')) {
    throw new Error('Include at least one implementation task and exactly one final review.')
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  function walk(id: string) {
    if (visited.has(id)) {
      return
    }
    if (visiting.has(id)) {
      throw new Error('Remove the cycle in task dependencies.')
    }
    const item = byId.get(id)
    if (!item) {
      throw new Error('A dependency points to a missing task.')
    }
    if (new Set(item.dependsOn).size !== item.dependsOn.length) {
      throw new Error('Remove duplicate dependencies from each task.')
    }
    visiting.add(id)
    item.dependsOn.forEach(walk)
    visiting.delete(id)
    visited.add(id)
  }
  walk(reviewers[0].id)
  if (visited.size !== tasks.length) {
    throw new Error('The final review must depend on all other tasks, directly or transitively.')
  }
}

function checkRepairChain(tasks: HarnessManifest['tasks']) {
  if (tasks.some(({ id }) => id.startsWith('repair_'))) {
    throw new Error('Task identifiers beginning with repair_ are reserved for generated repairs.')
  }
  const implementation = tasks.find((item) => item.role === 'implement')
  const test = tasks.find((item) => item.role === 'test')
  const review = tasks.find((item) => item.role === 'review')
  if (
    tasks.length !== 3 ||
    implementation?.dependsOn.length !== 0 ||
    test?.dependsOn.length !== 1 ||
    test.dependsOn[0] !== implementation.id ||
    review?.dependsOn.length !== 1 ||
    review.dependsOn[0] !== test.id
  ) {
    throw new Error(
      'Repair requires exactly three tasks in a single implement → test → review chain.'
    )
  }
}

export function parseHarness(text: string, format?: 'json' | 'yaml' | 'markdown'): HarnessManifest {
  if (
    typeof text !== 'string' ||
    new TextEncoder().encode(text).length > MAX_HARNESS_BYTES ||
    !text.isWellFormed()
  ) {
    throw new Error('Use a valid UTF-8 harness of at most 64 KiB.')
  }
  const source = text.replace(/^\uFEFF/, '')
  const markdown =
    format === 'markdown' || (!format && /^ {0,3}```[ \t]*devcrew-harness[ \t]*$/m.test(source))
  const payload = markdown ? markdownBlock(source) : source
  const result = schema.safeParse(decode(payload, format === 'json'))
  if (!result.success) {
    const issue = result.error.issues[0]
    const location = issue.path.join('.') || 'root'
    throw new Error(
      `Invalid harness at ${location}. Check version 1 fields and limits (1–12 tasks).`
    )
  }
  checkGraph(result.data.tasks)
  if (result.data.repair) {
    checkRepairChain(result.data.tasks)
  }
  checkLimits(result.data)
  return result.data
}
