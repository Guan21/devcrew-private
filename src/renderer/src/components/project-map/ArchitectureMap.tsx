import type { ContractEvent } from './contract-snapshot'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowRight, FileCode2, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { getRuntimePathBasename } from '../../../../shared/cross-platform-path'
import { ContractChanges } from './ContractChanges'
import { ArchitectureImpactPaths } from './ArchitectureImpactPaths'
import { useLanText } from './LanTeamControls'
import { scanArchitecture, type ArchitectureScan } from './architecture-scan'
import type { ArchitectureNode } from './architecture-graph'

type Props = {
  onContracts?: (events: ContractEvent[]) => void
  renderChanges?: (scan: ArchitectureScan) => ReactNode
  root: string
  excludePaths?: string[]
  file?: string
  onOpenFile: (path: string) => void
  onExplore: (view: 'activity' | 'progress', path: string) => void
}

export function ArchitectureMap(props: Props) {
  return <WorkspaceArchitecture key={JSON.stringify([props.root, props.excludePaths])} {...props} />
}
function WorkspaceArchitecture({
  renderChanges,
  onContracts,
  root,
  excludePaths,
  file,
  onOpenFile,
  onExplore
}: Props) {
  const text = useLanText()
  const [query, setQuery] = useState('')
  const [request, refresh] = useState({ priority: '', contracts: false })
  const [baseline, setBaseline] = useState<ArchitectureScan>()
  const [scan, setScan] = useState<ArchitectureScan>()
  const [progress, setProgress] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setProgress('')
    setFailed(false)
    setScan(undefined)
    const timer = setTimeout(() => {
      controller.abort()
      setFailed(true)
    }, 60000)
    let active = true
    void scanArchitecture(root, signal, (done, total) => setProgress(`${done} / ${total}`), {
      priority: request.priority,
      contracts: request.contracts,
      excludePaths
    })
      .then((result) => {
        if (active && !signal.aborted) {
          if (request.contracts) {
            setBaseline((prior) => prior ?? result)
          }
          setScan(result)
        }
      })
      .catch(() => {
        if (active) {
          setFailed(true)
        }
      })
      .finally(() => clearTimeout(timer))
    return () => {
      active = false
      clearTimeout(timer)
      controller.abort()
    }
  }, [root, request, excludePaths])
  const ranked = useMemo(
    () =>
      [...(scan?.nodes ?? [])].sort(
        (a, b) =>
          b.dependents.length - a.dependents.length || b.dependencies.length - a.dependencies.length
      ),
    [scan]
  )
  const needle = query.trim().toLowerCase()
  const results = ranked.filter(
    (node) =>
      node.path.toLowerCase().includes(needle) ||
      node.symbols.some((symbol) => symbol.name.toLowerCase().includes(needle))
  )
  const selected = file ? ranked.find((node) => node.path === file) : results[0]
  return (
    <section className="space-y-4 px-5 py-4 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-medium break-all">
            {text('Workspace dependencies', '工作区依赖关系')} · {getRuntimePathBasename(root)}
          </h2>
          <p className="text-xs text-muted-foreground">
            {text(
              'Local JS / TS snapshot · Relative imports only',
              '本地 JS / TS 快照 · 仅连接相对路径导入'
            )}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={!scan && !failed}
          onClick={() => refresh({ priority: query.trim(), contracts: !!baseline })}
        >
          <RefreshCw aria-hidden="true" />
          {baseline ? text('Compare changes', '对比变更') : text('Rescan', '重新扫描')}
        </Button>
      </header>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {baseline ? (
          <>
            <span>
              {text('Baseline captured', '基线已保存')} · {baseline.surfaces?.length ?? 0}{' '}
              {text('files', '个文件')}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                setBaseline(undefined)
                refresh({ priority: query.trim(), contracts: false })
              }}
            >
              {text('Clear baseline', '清除基线')}
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!scan}
              onClick={() => refresh({ priority: query.trim(), contracts: true })}
            >
              {text('Capture baseline', '保存基线')}
            </Button>
            <span>
              {text(
                'Compare saved JS/TS exports and SQL table definitions locally in this view.',
                '仅在当前视图本地对比已保存的 JS/TS 导出和 SQL 表定义。'
              )}
            </span>
          </>
        )}
      </div>
      {baseline && scan?.surfaces && scan !== baseline && (
        <ContractChanges
          onContracts={onContracts}
          baseline={baseline}
          scan={scan}
          onOpenFile={onOpenFile}
        />
      )}
      {failed ? (
        <p role="alert">
          {text(
            'Could not finish the local scan. Check workspace access and retry.',
            '本地扫描未完成，请检查工作区权限后重试。'
          )}
        </p>
      ) : !scan ? (
        <p role="status" className="flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" />
          {text('Reading workspace', '正在读取工作区')} {progress}
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground" role="status">
            {text('Files analyzed', '已分析文件')} {scan.surfaces?.length ?? ranked.length} /{' '}
            {scan.candidates} · {text('Links', '依赖关系')}{' '}
            {ranked.reduce((sum, node) => sum + node.dependencies.length, 0)}
            {(scan.listingLimited || (scan.surfaces?.length ?? ranked.length) < scan.candidates) &&
              text(
                ' · Partial scan. Enter a path fragment and rescan to prioritize matching files.',
                ' · 部分文件被跳过或超过限制。输入部分路径后重新扫描，可优先分析匹配文件。'
              )}
          </p>
          {ranked.length > 0 && renderChanges?.(scan)}
          {ranked.length === 0 ? (
            <p>
              {text(
                'No readable JavaScript or TypeScript sources found.',
                '没有找到可读取的 JavaScript 或 TypeScript 源文件。'
              )}
            </p>
          ) : (
            <div className="grid min-w-0 gap-4 xl:grid-cols-[16rem_minmax(0,1fr)]">
              <div className="min-w-0 space-y-2">
                <Input
                  type="search"
                  aria-label={text('Find file or symbol', '查找文件或符号')}
                  placeholder={text('Find file or symbol', '查找文件或符号')}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                <div className="flex justify-between px-2 text-xs text-muted-foreground">
                  <span>
                    {text('Files', '文件')} · {results.length}
                  </span>
                  <span>{text('Imported by', '被引用次数')}</span>
                </div>
                <div className="max-h-44 overflow-auto rounded-lg border border-border p-1 scrollbar-sleek xl:max-h-96">
                  {!results.length && (
                    <p className="p-2 text-xs">{text('No matches', '无匹配项')}</p>
                  )}
                  {results.map((node) => (
                    <Button
                      key={node.path}
                      variant={node === selected ? 'secondary' : 'ghost'}
                      size="sm"
                      className="flex w-full justify-start font-mono text-xs"
                      aria-pressed={node === selected}
                      title={node.path}
                      onClick={() => onOpenFile(node.path)}
                    >
                      <span className="min-w-0 truncate" dir="rtl">
                        <bdi>{node.path}</bdi>
                      </span>
                      <span className="ml-auto tabular-nums text-muted-foreground">
                        {node.dependents.length}
                      </span>
                    </Button>
                  ))}
                </div>
              </div>
              {selected ? (
                <ModuleDetail
                  key={selected.path}
                  node={selected}
                  scan={scan}
                  onOpenFile={onOpenFile}
                  onExplore={onExplore}
                />
              ) : (
                file && (
                  <div className="min-w-0 space-y-2">
                    <p className="break-all">{file}</p>
                    <p>
                      {text(
                        'This path is outside the analyzed files. Choose another file.',
                        '此路径不在已分析的文件中，请选择其他文件。'
                      )}
                    </p>
                  </div>
                )
              )}
            </div>
          )}
        </>
      )}
    </section>
  )
}

function ModuleDetail({
  scan,
  node,
  onOpenFile,
  onExplore
}: Pick<Props, 'onOpenFile' | 'onExplore'> & { node: ArchitectureNode; scan: ArchitectureScan }) {
  const text = useLanText()
  function neighbors(label: string, paths: string[]) {
    return (
      <div className="min-w-0 space-y-2">
        <h3 className="text-xs text-muted-foreground">
          {label} · {paths.length}
        </h3>
        <div className="max-h-64 space-y-1 overflow-auto scrollbar-sleek">
          {paths.map((path) => (
            <Button
              key={path}
              variant="outline"
              size="sm"
              className="h-auto min-h-8 w-full justify-start py-1 text-left font-mono text-xs break-all whitespace-normal"
              onClick={() => onOpenFile(path)}
            >
              {path}
            </Button>
          ))}
        </div>
      </div>
    )
  }
  const indirect = node.imports.filter((specifier) => !/^\.{1,2}(?:\/|$)/.test(specifier))
  return (
    <div className="min-w-0 space-y-4">
      <div className="grid items-center gap-2 rounded-lg border border-border p-3 lg:grid-cols-[1fr_auto_1fr_auto_1fr]">
        {neighbors(text('Imported by', '引用此文件'), node.dependents)}
        <ArrowRight
          className="size-4 rotate-90 justify-self-center text-muted-foreground lg:rotate-0"
          aria-hidden="true"
        />
        <div className="min-w-0 rounded-lg border border-ring bg-muted p-3 text-center">
          <FileCode2 className="mx-auto mb-2 size-5" aria-hidden="true" />
          <h3 className="font-mono text-xs font-semibold break-all">{node.path}</h3>
        </div>
        <ArrowRight
          className="size-4 rotate-90 justify-self-center text-muted-foreground lg:rotate-0"
          aria-hidden="true"
        />
        {neighbors(text('Imports', '导入文件'), node.dependencies)}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => onExplore('activity', node.path)}>
          {text('File activity', '文件活动')}
        </Button>
        <Button size="sm" variant="outline" onClick={() => onExplore('progress', node.path)}>
          {text('Related tasks', '关联任务')}
        </Button>
      </div>
      <ArchitectureImpactPaths scan={scan} selected={node.path} onOpenFile={onOpenFile} />
      {node.incomplete && (
        <p className="text-xs text-muted-foreground">
          {text(
            'Syntax errors or dynamic imports may limit coverage.',
            '存在语法错误或动态导入，分析结果可能不完整。'
          )}
        </p>
      )}
      <section>
        <h3 className="mb-2 font-medium">
          {text('Declarations', '声明')} · {node.symbols.length}
        </h3>
        <ul className="max-h-60 divide-y divide-border overflow-auto font-mono text-xs scrollbar-sleek">
          {node.symbols.slice(0, 200).map(({ name, kind, line }, i) => (
            <li className="flex gap-3 py-2" key={i}>
              <span className="text-muted-foreground">{kind}</span>
              <span className="min-w-0 break-all">{name}</span>
              <span className="ml-auto text-muted-foreground">L{line}</span>
            </li>
          ))}
        </ul>
        {node.symbols.length > 200 && (
          <p>{text('Showing the first 200 declarations.', '仅显示前 200 项声明。')}</p>
        )}
      </section>
      {node.unresolved.length > 0 && (
        <p className="text-xs break-all">
          {text('Unresolved relative imports', '未解析的相对引用')} · {node.unresolved.join(', ')}
        </p>
      )}
      {indirect.length > 0 && (
        <p className="text-xs break-all text-muted-foreground">
          {text('Packages and aliases', '包及别名')} · {indirect.join(', ')}
        </p>
      )}
    </div>
  )
}
