// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ArchitectureMap } from './ArchitectureMap'
import { buildArchitectureGraph, parseModule } from './architecture-graph'
import { scanArchitecture } from './architecture-scan'

vi.mock('./architecture-scan', () => ({ scanArchitecture: vi.fn() }))
vi.mock('./LanTeamControls', () => ({ useLanText: () => (en: string) => en }))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

async function inspect(files: Record<string, string>, partial = false) {
  const nodes = buildArchitectureGraph(
    Object.entries(files).map(([path, source]) => parseModule(path, source))
  )
  vi.mocked(scanArchitecture).mockResolvedValue({
    nodes,
    candidates: nodes.length,
    listingLimited: partial
  })
  const props = { root: '/demo', file: 'core.ts', onOpenFile: vi.fn(), onExplore: vi.fn() }
  const page = render(<ArchitectureMap {...props} />)
  await screen.findByRole('heading', { name: 'core.ts' })
  return { page, props }
}

it('shows one shortest chain per indirect importer and avoids cycles, aliases and outgoing edges', async () => {
  const { page, props } = await inspect({
    'core.ts': "import './page'; import './internal'",
    'internal.ts': '',
    'barrel.ts': "export * from './core'",
    'next.ts': "import './barrel'",
    'page.ts': "import './next'; import './barrel'",
    'direct.ts': "import './page'; import './core'",
    'alias.ts': "import '@app/core'"
  })
  const paths = within(screen.getByRole('region', { name: 'Potential impact' }))
  expect(paths.getAllByRole('button')).toHaveLength(2)
  expect(paths.getByText(/resolved relative imports/)).toBeTruthy()
  const row = paths.getByRole('button', { name: /page.ts/ })
  expect(row.textContent).toBe('page.ts → barrel.ts → core.ts')
  fireEvent.click(row)
  expect(props.onOpenFile).toHaveBeenCalledWith('page.ts')
  fireEvent.click(screen.getByRole('button', { name: 'Related tasks' }))
  expect(props.onExplore).toHaveBeenCalledWith('progress', 'core.ts')
  page.rerender(<ArchitectureMap {...props} file="direct.ts" />)
  expect(screen.queryByRole('region', { name: 'Potential impact' })).toBeNull()
  expect(scanArchitecture).toHaveBeenCalledOnce()
})

it('flags partial coverage and limits the number of displayed chains', async () => {
  await inspect(
    {
      'core.ts': '',
      'barrel.ts': "import './core'",
      ...Object.fromEntries(
        Array.from({ length: 30 }, (_, i) => [`caller-${i}.ts`, "import './barrel'"])
      )
    },
    true
  )
  const paths = within(screen.getByRole('region', { name: 'Potential impact' }))
  expect(paths.getAllByRole('button')).toHaveLength(16)
  expect(paths.getByText(/16 of 30/)).toBeTruthy()
  expect(paths.getByText(/Coverage is partial/)).toBeTruthy()
})

it('bounds deep chains and calls out unresolved links without guessing targets', async () => {
  await inspect({
    'core.ts': '',
    'module-1.ts': "import './core'; import './missing'",
    ...Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [`module-${i + 2}.ts`, `import './module-${i + 1}'`])
    )
  })
  const paths = within(screen.getByRole('region', { name: 'Potential impact' }))
  expect(paths.getAllByRole('button')).toHaveLength(5)
  expect(paths.getByText(/6 imports/)).toBeTruthy()
  expect(paths.getByText(/Coverage is partial/)).toBeTruthy()
  expect(paths.queryByText(/missing/)).toBeNull()
})
