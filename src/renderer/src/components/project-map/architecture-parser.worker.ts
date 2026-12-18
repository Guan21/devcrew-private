import { parseModule, buildArchitectureGraph, type ParsedModule } from './architecture-graph'
import { fingerprintSurface, type ContractFile } from './contract-snapshot'
import { readExportSurface } from './export-surface'
import { readSqlSurface } from './sql-surface'

const modules: ParsedModule[] = []
const surfaces: ContractFile[] = []
let failed = 0
type Input = { path: string; content: string; contracts?: boolean }
async function inspect(data: Input) {
  const { path, content, contracts } = data
  if (!contracts) {
    modules.push(parseModule(path, content))
    return
  }
  if (/\.sql$/i.test(path)) {
    surfaces.push(await fingerprintSurface(path, readSqlSurface(content)))
    return
  }
  let exports: ReturnType<typeof readExportSurface> | undefined
  const module = parseModule(path, content, (file) => {
    exports = readExportSurface(file)
  })
  if (exports) {
    surfaces.push(await fingerprintSurface(path, exports))
  }
  modules.push(module)
}

// Serialize digest work so completion cannot overtake a file or launch thousands of hashes at once.
let pending = Promise.resolve()
self.onmessage = ({ data }: MessageEvent<Input | null>) => {
  if (!data) {
    void pending.then(() =>
      self.postMessage({ nodes: buildArchitectureGraph(modules), surfaces, failed })
    )
    return
  }
  pending = pending
    .then(() => inspect(data))
    .catch(() => {
      failed++
    })
}
