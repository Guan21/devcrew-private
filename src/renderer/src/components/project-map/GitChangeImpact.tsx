import { useState } from 'react'
import {
  parseDevelopmentEvent,
  type DevelopmentEvent
} from '../../../../shared/development-event-schema'
import type { GitStatusEntry } from '../../../../shared/git-status-types'
import { Button } from '../ui/button'
import { ArchitectureImpactPaths } from './ArchitectureImpactPaths'
import type { ArchitectureScan } from './architecture-scan'
import { useLanText } from './LanTeamControls'

type Input = { scan: ArchitectureScan; entries: GitStatusEntry[]; capped: boolean }
type FileEvent = Extract<DevelopmentEvent, { eventType: 'file.changed' }>

// This is a local observation of the cache, with no claim about the author or edit time.
export function observeGitChanges({ scan, entries, capped }: Input) {
  const snapshot = crypto.randomUUID()
  const occurredAt = new Date().toISOString()
  const byPath = new Map<string, GitStatusEntry>()
  const excluded = new Set<string>()
  for (const entry of entries) {
    const { path, status } = entry
    if (status === 'renamed' && entry.oldPath && entry.oldPath !== path) {
      excluded.add(entry.oldPath)
    }
    if (
      status === 'deleted' ||
      entry.conflictStatus === 'unresolved' ||
      entry.submodule ||
      entry.submoduleRoot
    ) {
      excluded.add(path)
    }
    if (!byPath.has(path) || entry.area === 'staged') {
      byPath.set(path, entry)
    }
  }
  const events: FileEvent[] = []
  const nodes = scan.nodes.filter((node) => !excluded.has(node.path))
  for (const { path } of nodes) {
    const change = byPath.get(path)
    if (!change || !path.isWellFormed() || path.trim() !== path || /[\p{Cc}\p{Cf}]/u.test(path)) {
      continue
    }
    const { status } = change
    const parsed = parseDevelopmentEvent({
      version: 1,
      projectId: `local-git-snapshot:${snapshot}`,
      eventId: `${snapshot}:${events.length}`,
      source: 'desktop-git-cache',
      actor: { type: 'system', id: 'git-status' },
      eventType: 'file.changed',
      occurredAt,
      payload: {
        path,
        changeType: status === 'untracked' || status === 'copied' ? 'added' : status,
        metadata: { status }
      }
    })
    if (parsed.ok && parsed.value.eventType === 'file.changed') {
      events.push(parsed.value)
    }
  }
  return {
    scan,
    entries,
    capped,
    events,
    paths: events.map((event) => event.payload.path),
    excluded: byPath.size - events.length,
    graph: { ...scan, nodes }
  }
}

export function GitChangeImpact({
  scan,
  entries,
  capped,
  onOpenFile
}: Input & { onOpenFile: (path: string) => void }) {
  const text = useLanText()
  const [last, show] = useState<ReturnType<typeof observeGitChanges>>()
  const result =
    last?.scan === scan && last.entries === entries && last.capped === capped ? last : undefined
  return (
    <section className="min-w-0 space-y-2 rounded-lg border p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => show(result ? undefined : observeGitChanges({ scan, entries, capped }))}
        >
          {result
            ? text('Hide change impact', '收起变更影响')
            : text('Analyze Git changes', '分析 Git 变更')}
        </Button>
        <span className="text-muted-foreground">
          {text(
            'Cached Git status and last scan · Local only',
            'Git 状态缓存与上次扫描 · 仅限本机'
          )}
        </span>
      </div>
      {result && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <strong>
              {text(`Changed files · ${result.paths.length}`, `变更文件 · ${result.paths.length}`)}
            </strong>
            {capped && <span>{text('Partial Git listing', 'Git 记录不完整')}</span>}
          </div>
          {result.excluded > 0 && (
            <p className="text-muted-foreground">
              {text(
                `Excluded paths · ${result.excluded}. Deleted, conflicted or unscanned files may be missing.`,
                `有 ${result.excluded} 个路径未参与分析，可能包括已删除、存在冲突或未扫描的文件。`
              )}
            </p>
          )}
          {result.paths.length > 0 && (
            <>
              <ul className="max-h-32 overflow-auto scrollbar-sleek">
                {result.events.map((event) => (
                  <li key={event.eventId}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="w-full justify-start"
                      onClick={() => onOpenFile(event.payload.path)}
                    >
                      <span className="truncate font-mono">{event.payload.path}</span>
                    </Button>
                  </li>
                ))}
              </ul>
              <ArchitectureImpactPaths
                scan={result.graph}
                selected={result.paths}
                onOpenFile={onOpenFile}
              />
            </>
          )}
        </>
      )}
    </section>
  )
}
