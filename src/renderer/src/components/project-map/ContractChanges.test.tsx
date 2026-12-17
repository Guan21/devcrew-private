// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ArchitectureMap } from './ArchitectureMap'
import { scanArchitecture } from './architecture-scan'
import { buildArchitectureGraph, parseModule } from './architecture-graph'
vi.mock('./architecture-scan', () => ({ scanArchitecture: vi.fn() }))
vi.mock('./LanTeamControls', () => ({ useLanText: () => (en: string) => en }))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.resetAllMocks()
})
const nodes = buildArchitectureGraph([
  parseModule('api.ts', 'export interface Order{}'),
  parseModule('client.ts', "import './api'")
])
const plain = { nodes, candidates: 2, listingLimited: false }
const capture = (hash: string) => ({
  ...plain,
  candidates: 3,
  surfaces: [
    {
      path: 'api.ts',
      partial: false,
      entries: [{ name: 'Order', kind: 'interface' as const, hash }]
    },
    { path: 'client.ts', partial: false, entries: [] },
    { path: 'db.sql', partial: false, entries: [{ name: 'orders', kind: 'table' as const, hash }] }
  ]
})
const button = (name: string) => screen.getByRole('button', { name })
it('compares an explicit in-memory baseline and links to importers without treating SQL as a JS module', async () => {
  const run = vi
    .mocked(scanArchitecture)
    .mockResolvedValueOnce(plain)
    .mockResolvedValueOnce(capture('a'))
    .mockResolvedValueOnce(capture('b'))
    .mockResolvedValue(plain)
  const open = vi.fn()
  render(<ArchitectureMap root="/local" onOpenFile={open} onExplore={vi.fn()} />)
  await screen.findByRole('heading', { name: 'api.ts' })
  expect(run.mock.calls[0][3]?.contracts).not.toBe(true)
  fireEvent.click(button('Capture baseline'))
  await screen.findByText(/Baseline captured/)
  expect(run.mock.calls[1][3]?.contracts).toBe(true)
  fireEvent.click(button('Compare changes'))
  const view = within(await screen.findByRole('region', { name: 'Contract changes' }))
  expect(view.getByText('Order')).toBeTruthy()
  expect(view.getByText('orders')).toBeTruthy()
  expect(view.getAllByText('Changed')).toHaveLength(2)
  expect(view.queryByRole('button', { name: /db.sql/ })).toBeNull()
  fireEvent.click(view.getByRole('button', { name: /client.ts/ }))
  expect(open).toHaveBeenCalledWith('client.ts')
  fireEvent.click(button('Clear baseline'))
  await screen.findByRole('button', { name: 'Capture baseline' })
  expect(screen.queryByText('orders')).toBeNull()
})

it('never compares across local roots or lets retired scans publish', async () => {
  let resolve!: (v: ReturnType<typeof capture>) => void
  const onContracts = vi.fn()
  vi.mocked(scanArchitecture)
    .mockResolvedValueOnce(plain)
    .mockResolvedValueOnce(capture('a'))
    .mockReturnValueOnce(
      new Promise((r) => {
        resolve = r
      })
    )
    .mockResolvedValue(plain)
  const props = { onExplore: vi.fn(), onOpenFile: vi.fn(), onContracts }
  const { rerender } = render(<ArchitectureMap root="/local" {...props} />)
  await screen.findByRole('heading', { name: 'api.ts' })
  fireEvent.click(button('Capture baseline'))
  await screen.findByText(/Baseline captured/)
  fireEvent.click(button('Compare changes'))
  await screen.findByText(/Reading workspace/)
  rerender(<ArchitectureMap root="/other" {...props} />)
  resolve(capture('b'))
  await screen.findByRole('heading', { name: 'api.ts' })
  expect(screen.queryByText(/Baseline captured/)).toBeNull()
  expect(onContracts).not.toHaveBeenCalled()
})

it('cancels a stalled scan and ignores its late data after timeout', async () => {
  vi.useFakeTimers()
  let resolve!: (data: typeof plain) => void
  vi.mocked(scanArchitecture).mockReturnValueOnce(
    new Promise((r) => {
      resolve = r
    })
  )
  render(<ArchitectureMap root="/local" onOpenFile={vi.fn()} onExplore={vi.fn()} />)
  await act(async () => vi.advanceTimersByTimeAsync(60000))
  expect(vi.mocked(scanArchitecture).mock.calls[0][1].aborted).toBe(true)
  expect(screen.getByRole('alert')).toBeTruthy()
  await act(async () => {
    resolve(plain)
  })
  expect(screen.queryByRole('heading', { name: 'api.ts' })).toBeNull()
})
