import { describe, expect, it, vi } from 'vitest'
import { scanArchitecture } from './architecture-scan'

function fixture() {
  const fs = {
    listFiles: vi.fn(async () => [
      'src/a.ts',
      'src/inner.ts',
      'src/large.js',
      'src/missing.ts',
      'src/b.tsx',
      'src/dupe.js',
      'src/dupe.js',
      'link/b.ts',
      'dist/x.ts',
      '../escape.ts',
      '/x.ts',
      'bad\\x.js',
      'node_modules/lib.js',
      'vendor/run.js',
      '.private/a.ts',
      'src/styles.css',
      'README.md'
    ]),
    cancelListFiles: vi.fn(async () => {}),
    readDir: vi.fn(async ({ dirPath }: { dirPath: string }) => {
      if (dirPath === '/app') {
        return [
          { name: 'src', isSymlink: false, isDirectory: true },
          { name: 'link', isSymlink: true, isDirectory: true }
        ]
      }
      return ['a.ts', 'b.tsx', 'inner.ts', 'large.js', 'dupe.js', 'schema.sql', 'linked.sql'].map(
        (name) => ({
          name,
          isDirectory: false,
          isSymlink: name === 'inner.ts' || name === 'linked.sql'
        })
      )
    }),
    stat: vi.fn(async ({ filePath }: { filePath: string }) => ({
      size: filePath.endsWith('large.js') ? 10 ** 7 : 40,
      isDirectory: false,
      mtime: 1
    })),
    readFile: vi.fn(async ({ filePath }: { filePath: string }) => ({
      content: 'function demo(){}',
      isBinary: filePath.endsWith('b.tsx')
    }))
  }
  const paths: string[] = []
  const parser = {
    onmessage: vi.fn(),
    postMessage: vi.fn((data: { path: string } | null) => {
      if (data) {
        paths.push(data.path)
      } else {
        parser.onmessage({ data: { nodes: paths.map((path) => ({ path })) } })
      }
    }),
    terminate: vi.fn()
  }
  return {
    fs,
    parser,
    run: (signal: AbortSignal, priority = '', excludePaths?: string[], contracts = false) =>
      scanArchitecture(
        '/app',
        signal,
        vi.fn(),
        { priority, excludePaths, contracts },
        fs,
        () => parser as unknown as Worker
      )
  }
}

describe('workspace architecture scan', () => {
  it('rejects entries from a nested checkout even if the inventory returns them', async () => {
    const { fs, run } = fixture()
    fs.listFiles.mockResolvedValue(['src/a.ts'])
    expect((await run(new AbortController().signal, '', ['/app/src'])).candidates).toBe(0)
    expect(fs.readFile).not.toHaveBeenCalled()
  })
  it('prioritizes matching paths before the file cap without using the search query as a path', async () => {
    const { fs, run } = fixture()
    fs.listFiles.mockResolvedValue([
      ...Array.from({ length: 601 }, (_, i) => `src/0${i}.ts`),
      'src/a.ts'
    ])
    const result = await run(new AbortController().signal, 'src/a')
    expect(result.nodes.map((node) => node.path)).toEqual(['src/a.ts'])
    expect(result.candidates).toBe(602)
  })
  it('skips unsafe paths, links, missing, large and binary files and reports partial coverage', async () => {
    const { run, fs, parser } = fixture()
    const result = await run(new AbortController().signal)
    expect(result.nodes.map((n) => n.path).sort()).toEqual(['src/a.ts', 'src/dupe.js'])
    expect(result.candidates).toBe(7)
    expect(fs.readDir).toHaveBeenCalledTimes(2)
    expect(fs.readFile).toHaveBeenCalledTimes(3)
    expect(parser.terminate).toHaveBeenCalledOnce()
  })
  it('only sends SQL files to the worker after explicit opt-in and still rejects links and hidden paths', async () => {
    const { fs, run, parser } = fixture()
    fs.listFiles.mockResolvedValue([
      'src/schema.sql',
      'src/linked.sql',
      'src/.env.sql',
      '../other.sql',
      '.hidden/private.sql'
    ])
    expect((await run(new AbortController().signal)).candidates).toBe(0)
    expect(fs.readFile).not.toHaveBeenCalled()
    await run(new AbortController().signal, '', undefined, true)
    expect(fs.readFile).toHaveBeenCalledExactlyOnceWith({ filePath: '/app/src/schema.sql' })
    expect(parser.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'src/schema.sql', contracts: true })
    )
  })
  it('cancels the listing before a retired workspace can start reading', async () => {
    const { fs, run } = fixture()
    const controller = new AbortController()
    const result = run(controller.signal)
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(fs.cancelListFiles).toHaveBeenCalledOnce()
    expect(fs.readDir).not.toHaveBeenCalled()
  })
  it('terminates the parser during a pending read and never feeds it late content', async () => {
    const { fs, run, parser } = fixture()
    const controller = new AbortController()
    fs.readFile.mockImplementation(async () => {
      controller.abort()
      return { content: 'late', isBinary: false }
    })
    await expect(run(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(parser.terminate).toHaveBeenCalledOnce()
    expect(parser.postMessage).not.toHaveBeenCalled()
  })
})
