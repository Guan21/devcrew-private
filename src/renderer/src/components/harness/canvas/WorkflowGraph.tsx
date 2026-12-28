import { useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { CanvasTask } from './canvas-graph'

const width = 136
const height = 56
const padding = 16
const maxOffset = 3000
const coordinate = z.number().min(0).max(maxOffset)
const point = z.strictObject({ x: coordinate, y: coordinate })
type Point = z.infer<typeof point>
const schema = z.strictObject({
  zoom: z.number().min(0.5).max(2).multipleOf(0.25),
  positions: z.record(z.string().max(48), point)
})
type Layout = z.infer<typeof schema>
const initial: Layout = { zoom: 1, positions: {} }

function loadLayout(key: string): Layout {
  try {
    const raw = localStorage.getItem(key)
    if (raw && raw.length < 4096) {
      return schema.parse(JSON.parse(raw))
    }
  } catch {
    // Local layout is optional and never participates in plan validation.
  }
  return initial
}

function defaultPosition(index: number) {
  const row = Math.floor(index / 4)
  const col = row % 2 ? 3 - (index % 4) : index % 4
  return { x: padding + col * (width + 32), y: padding + row * (height + 32) }
}

function edge(from: Point, to: Point) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const ratio = Math.max(Math.abs(dx) / width, Math.abs(dy) / height)
  if (ratio <= 1) {
    return undefined
  }
  const x = to.x + width / 2 - (dx * 0.5) / ratio
  const y = to.y + height / 2 - (dy * 0.5) / ratio
  return `M ${from.x + width / 2} ${from.y + height / 2} L ${x} ${y}`
}

type Props = {
  tasks: CanvasTask[]
  layoutKey: string
  selectedId: string
  onSelect: (id: string) => void
  readOnly: boolean
}

function bound(value: number) {
  return Math.max(0, Math.min(maxOffset, Math.round(value)))
}

export function WorkflowGraph({ tasks, layoutKey, selectedId, onSelect, readOnly }: Props) {
  const marker = useId()
  const storageKey = `devcrew.harness-layout.v1.${layoutKey}`
  const [layout, setLayout] = useState(() => loadLayout(storageKey))
  const [failed, setFailed] = useState(false)
  const [moving, setMoving] = useState<{ id: string; point: Point }>()
  const origin = useRef<{ pointer: number; x: number; y: number } | null>(null)
  const { zoom, positions } = layout
  const points = new Map<string, Point>(
    tasks.map(({ id }, index) => [
      id,
      moving?.id === id
        ? moving.point
        : Object.hasOwn(positions, id)
          ? positions[id]
          : defaultPosition(index)
    ])
  )
  const w = Math.max(...Array.from(points.values(), (p) => p.x), 0) + width + padding
  const h = Math.max(...Array.from(points.values(), (p) => p.y), 0) + height + padding

  function save(next: Layout) {
    if (readOnly) {
      return
    }
    setLayout(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }
  function move(id: string, p: Point) {
    const kept = Object.fromEntries(Object.entries(positions).filter(([key]) => points.has(key)))
    save({ zoom, positions: { ...kept, [id]: p } })
  }
  function cancel() {
    origin.current = null
    setMoving(undefined)
  }
  return (
    <div className="space-y-2">
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="mr-auto">
            {translate(
              'harness.canvasDrag',
              'Drag steps or use arrow keys. Only dependencies change order.'
            )}
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={zoom <= 0.5}
            onClick={() => save({ ...layout, zoom: zoom - 0.25 })}
          >
            {translate('harness.canvasZoomOut', 'Zoom out')}
          </Button>
          <span className="tabular-nums">{Math.round(zoom * 100)}%</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={zoom >= 2}
            onClick={() => save({ ...layout, zoom: zoom + 0.25 })}
          >
            {translate('harness.canvasZoomIn', 'Zoom in')}
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => save(initial)}>
            {translate('harness.canvasReset', 'Reset layout')}
          </Button>
        </div>
      )}
      <div className="scrollbar-sleek max-h-80 overflow-auto rounded-lg border bg-muted/30">
        <div
          className="relative mx-auto overflow-hidden"
          style={{ width: w * zoom, height: h * zoom }}
        >
          <div
            className="relative origin-top-left"
            style={{ width: w, height: h, transform: `scale(${zoom})` }}
          >
            <svg
              aria-hidden="true"
              width={w}
              height={h}
              className="pointer-events-none absolute inset-0 text-muted-foreground"
            >
              <defs>
                <marker
                  id={marker}
                  markerWidth="6"
                  markerHeight="6"
                  refX="6"
                  refY="3"
                  orient="auto"
                >
                  <path d="M0 0L6 3L0 6Z" fill="currentColor" />
                </marker>
              </defs>
              {tasks.map((task) =>
                task.dependsOn.map((dep) => {
                  const from = points.get(dep)
                  return (
                    from && (
                      <path
                        key={`${task.id}:${dep}`}
                        d={edge(from, points.get(task.id)!)}
                        stroke="currentColor"
                        strokeWidth={1.5}
                        markerEnd={`url(#${marker})`}
                      />
                    )
                  )
                })
              )}
            </svg>
            {tasks.map((task) => {
              const { id } = task
              const p = points.get(id)!
              return (
                <Button
                  key={id}
                  type="button"
                  variant="outline"
                  aria-pressed={id === selectedId}
                  className={cn(
                    'absolute flex-col items-start gap-0 bg-card px-3 text-card-foreground transition-none dark:bg-card',
                    id === selectedId && 'z-10 ring-2 ring-ring',
                    !readOnly && 'touch-none cursor-grab active:cursor-grabbing',
                    moving?.id === id && 'z-20'
                  )}
                  style={{ top: p.y, left: p.x, width, height }}
                  onClick={() => onSelect(id)}
                  onKeyDown={(e) => {
                    if (readOnly) {
                      return
                    }
                    const delta = new Map([
                      ['ArrowRight', [8, 0]],
                      ['ArrowLeft', [-8, 0]],
                      ['ArrowUp', [0, -8]],
                      ['ArrowDown', [0, 8]]
                    ]).get(e.key)
                    if (delta) {
                      e.preventDefault()
                      move(id, { x: bound(p.x + delta[0]), y: bound(p.y + delta[1]) })
                    }
                  }}
                  onPointerDown={(e) => {
                    if (readOnly || e.button !== 0 || origin.current) {
                      return
                    }
                    e.currentTarget.setPointerCapture(e.pointerId)
                    origin.current = {
                      pointer: e.pointerId,
                      x: e.clientX - p.x * zoom,
                      y: e.clientY - p.y * zoom
                    }
                  }}
                  onPointerMove={(e) => {
                    const start = origin.current
                    if (!start || start.pointer !== e.pointerId || readOnly) {
                      return
                    }
                    setMoving({
                      id,
                      point: {
                        x: bound((e.clientX - start.x) / zoom),
                        y: bound((e.clientY - start.y) / zoom)
                      }
                    })
                  }}
                  onPointerUp={(e) => {
                    if (origin.current?.pointer !== e.pointerId) {
                      return
                    }
                    if (moving?.id === id) {
                      move(id, moving.point)
                    }
                    cancel()
                  }}
                  onLostPointerCapture={cancel}
                  onPointerCancel={cancel}
                >
                  <span className="w-full truncate text-start">{id}</span>
                  <span className="text-xs font-normal text-muted-foreground">{task.agent}</span>
                </Button>
              )
            })}
          </div>
        </div>
      </div>
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          {translate('harness.canvasSaveFailed', 'Layout could not be saved on this device.')}
        </p>
      )}
    </div>
  )
}
