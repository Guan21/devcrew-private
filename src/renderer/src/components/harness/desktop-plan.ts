import { MAX_HARNESS_BYTES, parseHarness } from '../../../../shared/harness/manifest'
import { workflowPreview } from '../../../../shared/harness/preview'

export async function importWorkflow(file: File) {
  const extension = file.name.split('.').at(-1)?.toLowerCase()
  if (
    !extension ||
    !file.name.includes('.') ||
    !['json', 'yaml', 'yml', 'markdown', 'md'].includes(extension) ||
    file.size > MAX_HARNESS_BYTES
  ) {
    throw new Error('Choose a JSON, YAML or Markdown file up to 64 KiB.')
  }
  const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  const format = extension === 'json' ? 'json' : extension.startsWith('m') ? 'markdown' : 'yaml'
  parseHarness(source, format)
  return source
}

export async function desktopPlan(source: string) {
  const manifest = parseHarness(source)
  const content = JSON.stringify(manifest)
  const bytes = new TextEncoder().encode(content)
  if (bytes.length > MAX_HARNESS_BYTES) {
    throw new Error('Exported JSON exceeds 64 KiB.')
  }
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  const digest = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
  return { ...workflowPreview(manifest), content, digest }
}
export type DesktopPlan = Awaited<ReturnType<typeof desktopPlan>>
