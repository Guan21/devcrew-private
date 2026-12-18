import { useMemo, useEffect } from 'react'
import { Button } from '../ui/button'
import { useLanText } from './LanTeamControls'
import { ArchitectureImpactPaths } from './ArchitectureImpactPaths'
import { compareContracts, contractEvents, type ContractEvent } from './contract-snapshot'
import type { ArchitectureScan } from './architecture-scan'

export function ContractChanges({
  baseline,
  onContracts,
  scan,
  onOpenFile
}: {
  onContracts?: (events: ContractEvent[]) => void
  baseline: ArchitectureScan
  scan: ArchitectureScan
  onOpenFile: (path: string) => void
}) {
  const text = useLanText()
  const { changes, compared, partial } = useMemo(
    () => compareContracts(baseline.surfaces ?? [], scan.surfaces ?? []),
    [baseline, scan]
  )
  useEffect(() => {
    if (!onContracts) {
      return
    }
    onContracts(contractEvents(changes))
    return () => onContracts([])
  }, [changes, onContracts])
  const sources = useMemo(
    () => [...new Set(changes.filter((c) => c.kind !== 'table').map((c) => c.path))],
    [changes]
  )
  const limited = (s: ArchitectureScan) =>
    s.listingLimited || (s.surfaces?.length ?? 0) < s.candidates
  const labels = {
    changed: text('Changed', '已更改'),
    added: text('Added', '已新增'),
    removed: text('Removed', '已移除')
  }
  const kinds = {
    table: text('Table', '表'),
    function: text('Function', '函数'),
    interface: text('Interface', '接口'),
    type: text('Type', '类型'),
    class: text('Class', '类'),
    value: text('Value', '值'),
    enum: text('Enum', '枚举'),
    reexport: text('Re-export', '转导出')
  }
  const title = text('Contract changes', '接口与表结构变更')
  return (
    <section
      aria-label={title}
      data-contract-changes
      className="min-w-0 space-y-2 rounded-lg border p-3 text-xs"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">
          {title} · {changes.length}
        </h3>
        <span className="text-muted-foreground">
          {text('Files compared', '对比文件')} · {compared}
        </span>
      </header>
      <p className="text-muted-foreground">
        {text(
          'Compares declarations in matching files. Check compatibility before merging.',
          '对比两次快照中同路径的声明。合并前请确认兼容性。'
        )}
      </p>
      {(partial || limited(scan) || limited(baseline) || !compared) && (
        <p role="status">
          {text(
            'Partial coverage. Missing files and uncertain additions or removals are excluded.',
            '覆盖不完整。未比较缺失文件，也未计入无法确定的新增或移除。'
          )}
        </p>
      )}
      {changes.length > 0 && (
        <ul className="max-h-52 divide-y overflow-auto scrollbar-sleek">
          {changes.slice(0, 80).map(({ name, kind, path, action }) => (
            <li
              key={JSON.stringify([path, kind, name])}
              data-change={action}
              className="flex flex-wrap items-center gap-2 break-all py-1.5"
            >
              <strong>{labels[action]}</strong>
              <span className="text-muted-foreground">{kinds[kind]}</span>
              <bdi className="select-text font-mono">{name}</bdi>
              {kind === 'table' ? (
                <bdi className="ml-auto select-text font-mono text-muted-foreground">{path}</bdi>
              ) : (
                <Button
                  size="xs"
                  variant="ghost"
                  type="button"
                  className="ml-auto min-w-0 font-mono"
                  onClick={() => onOpenFile(path)}
                >
                  <bdi className="truncate">{path}</bdi>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {changes.length > 80 && (
        <p>{text('Showing the first 80 changes.', '仅显示前 80 条变更。')}</p>
      )}
      {sources.length > 0 && (
        <ArchitectureImpactPaths scan={scan} selected={sources} onOpenFile={onOpenFile} />
      )}
    </section>
  )
}
