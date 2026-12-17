import { useMemo } from 'react'
import { Button } from '../ui/button'
import type { ArchitectureScan } from './architecture-scan'
import { useLanText } from './LanTeamControls'

const maxImports = 6
const maxRows = 16

function traceImporters(scan: ArchitectureScan, selected: string | readonly string[]) {
  const modules = new Map(scan.nodes.map((node) => [node.path, node]))
  const roots = typeof selected === 'string' ? [selected] : selected
  const visited = new Set(roots)
  const queue = roots.map((path) => [path])
  const paths: string[][] = []
  let direct = 0
  let count = 0
  let deeper = false
  // Breadth first keeps one shortest chain, including through cycles and re-exports.
  for (const chain of queue) {
    const node = modules.get(chain[0])
    if (!node) {
      continue
    }
    for (const importer of node.dependents) {
      if (visited.has(importer) || !modules.has(importer)) {
        continue
      }
      if (chain.length > maxImports) {
        deeper = true
        continue
      }
      visited.add(importer)
      const path = [importer, ...chain]
      queue.push(path)
      if (chain.length === 1) {
        direct++
      }
      if (chain.length > 1 || typeof selected !== 'string') {
        count++
        if (paths.length < maxRows) {
          paths.push(path)
        }
      }
    }
  }
  const partial =
    scan.listingLimited ||
    scan.nodes.length + (scan.surfaces?.filter((file) => /\.sql$/i.test(file.path)).length ?? 0) <
      scan.candidates ||
    scan.nodes.some((node) => node.incomplete || node.unresolved.length > 0)
  return { paths, count, direct, deeper, partial }
}

export function ArchitectureImpactPaths({
  scan,
  selected,
  onOpenFile
}: {
  scan: ArchitectureScan
  selected: string | readonly string[]
  onOpenFile: (path: string) => void
}) {
  const text = useLanText()
  const { paths, count, direct, deeper, partial } = useMemo(
    () => traceImporters(scan, selected),
    [scan, selected]
  )
  const group = typeof selected !== 'string'
  if (!paths.length && !group) {
    return null
  }
  const title = group
    ? text('Importers of changed files', '变更文件的引用方')
    : text('Potential impact', '潜在影响')
  return (
    <section aria-label={title} className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-medium">{title}</h3>
        <span className="text-xs tabular-nums text-muted-foreground">
          {group ? (
            <>
              {text(`Direct · ${direct}`, `直接引用 · ${direct}`)} ·{' '}
              {text(`Indirect · ${count - direct}`, `间接引用 · ${count - direct}`)}
              {count > paths.length &&
                text(` · Showing first ${paths.length}`, ` · 显示前 ${paths.length} 条`)}
            </>
          ) : count > paths.length ? (
            text(
              `Showing ${paths.length} of ${count} indirect importers`,
              `间接引用文件共 ${count} 个，显示前 ${paths.length} 个`
            )
          ) : (
            text(`Indirect importers · ${count}`, `间接引用文件 · ${count}`)
          )}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {paths.length === 0
          ? text('No other importers found in this snapshot.', '本次快照中没有找到其他引用文件。')
          : text(
              'Each path follows resolved relative imports in this snapshot. Select a path to inspect the first file. Actual effects depend on how the code is used.',
              '路径按本次快照中已解析的相对导入关系排列。点击路径可查看首个文件，实际影响取决于代码用法。'
            )}
      </p>
      {partial && (
        <p className="text-xs text-muted-foreground">
          {text(
            'Coverage is partial. Some files or imports could not be analyzed.',
            '部分文件或导入未能分析，结果可能不完整。'
          )}
        </p>
      )}
      {deeper && (
        <p className="text-xs text-muted-foreground">
          {text(
            `Paths longer than ${maxImports} imports are excluded.`,
            `仅追溯 ${maxImports} 层导入关系。`
          )}
        </p>
      )}
      {paths.length > 0 && (
        <ul className="max-h-52 overflow-auto rounded-lg border border-border p-1 scrollbar-sleek">
          {paths.map(([first, ...rest]) => (
            <li key={first}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-auto min-h-8 w-full justify-start py-1 text-left font-mono text-xs whitespace-normal"
                onClick={() => onOpenFile(first)}
              >
                <span className="min-w-0 break-all" dir="ltr">
                  <bdi className="font-semibold">{first}</bdi>
                  {rest.map((path) => (
                    <span className="text-muted-foreground" key={path}>
                      {' '}
                      → <bdi>{path}</bdi>
                    </span>
                  ))}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
