// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseHarness, type HarnessManifest } from '../../../../../shared/harness/manifest'
import { studioManifest } from '../../../../../shared/harness/studio/stages'
import { desktopPlan } from '../desktop-plan'
import { splitTask } from './canvas-graph'
import HarnessCanvas from './HarnessCanvas'

let root: Root
let container: HTMLDivElement
const change = vi.fn<(manifest: HarnessManifest) => void>()

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  localStorage.clear()
  vi.clearAllMocks()
})

function Editor({
  readOnly = false,
  layoutKey = 'demo',
  initial = studioManifest(),
  runStates
}: {
  readOnly?: boolean
  layoutKey?: string
  initial?: HarnessManifest
  runStates?: ReadonlyMap<string, string>
}) {
  const [manifest, setManifest] = useState(initial)
  const [selectedId, onSelect] = useState('design')
  return (
    <HarnessCanvas
      manifest={manifest}
      onChange={(next) => {
        change(next)
        setManifest(next)
      }}
      selectedId={selectedId}
      onSelect={onSelect}
      readOnly={readOnly}
      layoutKey={layoutKey}
      runStates={runStates}
    />
  )
}
function button(text: string) {
  const node = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === text)
  expect(node, text).toBeDefined()
  return node!
}
function input(field: HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function tab(name: string) {
  act(() => {
    button(name).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
  })
}

it('updates the third step only, groups typing and undoes dependency edits separately', () => {
  act(() => root.render(<Editor />))
  const field = container.querySelector('textarea')!
  input(field, 'Prepare')
  input(field, 'Prepare next design')
  const expected = studioManifest()
  expected.tasks[2].spec = 'Prepare next design'
  expect(change).toHaveBeenLastCalledWith(expected)
  const dep = container.querySelector<HTMLElement>('[role="checkbox"][aria-checked="true"]')!
  act(() => dep.click())
  expect(change.mock.lastCall![0].tasks[2].dependsOn).toEqual([])
  act(() => button('Undo edit').click())
  expect(change).toHaveBeenLastCalledWith(expected)
  act(() => button('Undo edit').click())
  expect(change).toHaveBeenLastCalledWith(studioManifest())
  expect(button('Undo edit').disabled).toBe(true)
})

it('reconnects every direct consumer in a serial split and restores the original on undo', () => {
  act(() => root.render(<Editor />))
  act(() => container.querySelector('summary')!.click())
  input(container.querySelector('details textarea')!, 'Verify edge cases')
  act(() => button('Insert step').click())
  const next = change.mock.lastCall![0]
  expect(parseHarness(JSON.stringify(next))).toEqual(next)
  expect(next.tasks[3]).toMatchObject({
    id: 'design_2',
    dependsOn: ['design'],
    spec: 'Verify edge cases'
  })
  expect(next.tasks[4].dependsOn).toEqual(['design_2'])
  expect(container.querySelector('textarea')!.value).toBe('Verify edge cases')
  act(() => button('Undo edit').click())
  expect(change).toHaveBeenLastCalledWith(studioManifest())
})

it('keeps layout isolated, persists drag and zoom, and never emits semantic changes', async () => {
  const initial = studioManifest()
  const before = await desktopPlan(JSON.stringify(initial))
  act(() => root.render(<Editor initial={initial} />))
  const node = button('designcodex')
  const move = (type: string, x: number, y: number) =>
    act(() => {
      node.dispatchEvent(
        new PointerEvent(type, { pointerId: 7, bubbles: true, clientX: x, clientY: y, button: 0 })
      )
    })
  const original = node.style.left
  node.setPointerCapture = vi.fn()
  move('pointerdown', 100, 100)
  move('pointermove', 125, 108)
  move('pointerup', 125, 108)
  expect(node.style.left).toBe(`${Number.parseInt(original) + 25}px`)
  act(() => {
    node.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }))
  })
  act(() => button('Zoom in').click())
  act(() => root.render(<Editor layoutKey="different" />))
  expect(button('designcodex').style.left).toBe(original)
  act(() => root.render(<Editor />))
  expect(button('designcodex').style.left).toBe(`${Number.parseInt(original) + 33}px`)
  expect(container.textContent).toContain('125%')
  expect(change).not.toHaveBeenCalled()
  const layout = localStorage.getItem('devcrew.harness-layout.v1.demo')!
  expect(JSON.parse(layout)).toEqual({
    zoom: 1.25,
    positions: { design: { x: Number.parseInt(original) + 33, y: 24 } }
  })
  expect(await desktopPlan(JSON.stringify(initial))).toEqual(before)
  act(() => button('Reset layout').click())
  expect(button('designcodex').style.left).toBe(original)
  expect(change).not.toHaveBeenCalled()
  expect(await desktopPlan(JSON.stringify(initial))).toEqual(before)
})

it('keeps the list keyboard accessible and locks edits in the run view and an active version', () => {
  act(() => root.render(<Editor />))
  tab('List')
  const steps = container.querySelectorAll<HTMLButtonElement>('li button')
  expect(steps).toHaveLength(7)
  act(() => steps[5].click())
  expect(container.querySelector('textarea')!.value).toBe(studioManifest().tasks[5].spec)
  tab('Run')
  expect(container.textContent).toContain('No verified run data')
  expect(container.querySelector('textarea')!.readOnly).toBe(true)
  act(() => root.render(<Editor readOnly runStates={new Map([['design', 'Running']])} />))
  expect(container.textContent).toContain('Running')
  expect(container.textContent).toContain('Unverified')
  tab('Design')
  expect(container.querySelector('[role=combobox]')!.hasAttribute('disabled')).toBe(true)
  expect(container.querySelector('textarea')!.readOnly).toBe(true)
  expect(container.querySelector('[role="checkbox"],details')).toBeNull()
  act(() => {
    button('designcodex').dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' })
    )
  })
  expect(localStorage.length).toBe(0)
  expect(change).not.toHaveBeenCalled()
})

it('guards review, repair, and version 1 size and count limits', () => {
  const m = studioManifest()
  expect(() => splitTask(m, 'review', 'Extra')).toThrow(/one final review/)
  expect(() =>
    splitTask({ ...m, repair: { maxRounds: 1, spec: 'Fix', retest: 'Check' } }, 'test', 'Extra')
  ).toThrow(/repair/)
  expect(() => splitTask(m, 'test', 'x'.repeat(4001))).toThrow(/Invalid harness/)
  let next = m
  for (let index = 0; index < 5; index++) {
    next = splitTask(next, 'design', 'Extra').next
  }
  expect(next.tasks.map((t) => t.id)).toContain('design_6')
  expect(() => splitTask(next, 'design', 'Extra')).toThrow(/12 tasks/)
  expect(m).toEqual(studioManifest())
})

it('redirects fan-out edges while preserving unrelated dependencies and bounded ids', () => {
  const m = studioManifest()
  const id = 'd'.repeat(48)
  m.tasks[2].id = id
  m.tasks[3].dependsOn = [id]
  m.tasks[4].dependsOn = ['breakdown', id]
  const { next, nextId } = splitTask(m, id, 'Extra')
  expect(nextId).toHaveLength(48)
  expect(next.tasks[4].dependsOn).toEqual([nextId])
  expect(next.tasks[5].dependsOn).toEqual(['breakdown', nextId])
  expect(m.tasks[4].dependsOn).toEqual(['breakdown', id])
})
it('replaces only the selected agent via keyboard, with separate undo', async () => {
  act(() => root.render(<Editor />))
  const select = container.querySelector<HTMLElement>('[role=combobox]')!
  await act(async () => {
    select.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
  })
  const claude = Array.from(document.querySelectorAll<HTMLElement>('[role=option]')).find(
    (option) => option.textContent === 'Claude'
  )
  expect(claude).toBeDefined()
  await act(async () => {
    claude!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
  })
  const expected = studioManifest()
  expected.tasks[2].agent = 'claude'
  expect(change).toHaveBeenLastCalledWith(expected)
  act(() => button('Undo edit').click())
  expect(change).toHaveBeenLastCalledWith(studioManifest())
})
it('rejects malformed or oversized layout coordinates and recovers from a storage failure', () => {
  localStorage.setItem(
    'devcrew.harness-layout.v1.demo',
    JSON.stringify({ zoom: 2, positions: { design: { x: 1e12, y: 2 } } })
  )
  act(() => root.render(<Editor />))
  expect(container.textContent).toContain('100%')
  const setItem = vi.fn().mockImplementationOnce(() => {
    throw new Error('quota')
  })
  vi.stubGlobal('localStorage', { setItem })
  try {
    act(() => button('Zoom out').click())
    expect(container.querySelector('[role=alert]')!.textContent).toContain('could not be saved')
    act(() => button('Reset layout').click())
    expect(container.querySelector('[role=alert]')).toBeNull()
    expect(change).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})
