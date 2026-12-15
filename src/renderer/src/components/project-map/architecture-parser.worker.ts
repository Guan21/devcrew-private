import { parseModule, buildArchitectureGraph, type ParsedModule } from './architecture-graph'

const modules: ParsedModule[] = []
let failed = 0
self.onmessage = ({ data }: MessageEvent<{ path: string; content: string } | null>) => {
  if (!data) {
    self.postMessage({ nodes: buildArchitectureGraph(modules), failed })
    return
  }
  try {
    modules.push(parseModule(data.path, data.content))
  } catch {
    failed++
  }
}
