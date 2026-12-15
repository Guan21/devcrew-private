import { describe, expect, it } from 'vitest'
import { buildArchitectureGraph, parseModule } from './architecture-graph'

describe('project architecture', () => {
  it('reads TSX declarations and literal references without executing source or matching comments', () => {
    const parsed = parseModule(
      'src/app.tsx',
      [
        "import type { User } from './types'",
        "export * from './types'",
        "import React from 'react'",
        "// require('./not-an-import')",
        'const text = "import \'./fake\'"',
        'export const Panel = () => <p>Hello</p>',
        'class Screen {',
        "  load() { return import('./page.js') }",
        '}',
        "function init() { return require('./init') }",
        "throw new Error('never execute')"
      ].join('\n')
    )
    expect(parsed).toEqual({
      path: 'src/app.tsx',
      imports: ['./types', 'react', './page.js', './init'],
      incomplete: false,
      symbols: [
        { name: 'Panel', kind: 'function', line: 6 },
        { name: 'Screen', kind: 'class', line: 7 },
        { name: 'load', kind: 'method', line: 8 },
        { name: 'init', kind: 'function', line: 10 }
      ]
    })
  })

  it('links relative paths inside the scan only, with reverse edges, duplicates and cycles', () => {
    const graph = buildArchitectureGraph([
      parseModule(
        'app.ts',
        "import './ui'; import './ui/index.js'; import '@scope/pkg'; import '../app'"
      ),
      parseModule('ui/index.tsx', "export * from '../app'; import './missing'; import './shared'"),
      parseModule('ui/shared.jsx', 'export const Icon = () => <b/>')
    ])
    expect(graph).toMatchObject([
      {
        path: 'app.ts',
        dependencies: ['ui/index.tsx'],
        dependents: ['ui/index.tsx'],
        unresolved: ['../app']
      },
      {
        path: 'ui/index.tsx',
        dependencies: ['app.ts', 'ui/shared.jsx'],
        dependents: ['app.ts'],
        unresolved: ['./missing']
      },
      { path: 'ui/shared.jsx', dependencies: [], dependents: ['ui/index.tsx'], unresolved: [] }
    ])
  })

  it('treats explicit directories and parent directories as index lookups', () => {
    const graph = buildArchitectureGraph([
      parseModule('src/main.js', "import '.'; import '..'; import './widgets/'"),
      ...['src.ts', 'src/index.js', 'index.js', 'src/widgets.js', 'src/widgets/index.js'].map(
        (file) => parseModule(file, '')
      )
    ])
    expect(graph[0].dependencies).toEqual(['src/index.js', 'index.js', 'src/widgets/index.js'])
  })

  it('prefers explicit files and resolves emitted JS paths to available TS sources', () => {
    const graph = buildArchitectureGraph([
      parseModule(
        'main.mts',
        "import './util.js'; import lib = require('./lib.cjs'); type T = import('./model.mjs').T"
      ),
      ...['util.ts', 'util.js', 'lib.cts', 'model.mts'].map((file) => parseModule(file, ''))
    ])
    expect(graph[0].dependencies).toEqual(['util.js', 'lib.cts', 'model.mts'])
  })

  it('marks parse errors and nonliteral imports incomplete without inventing targets', () => {
    expect(parseModule('bad.ts', 'function broken(').incomplete).toBe(true)
    expect(
      parseModule('dynamic.cjs', "const a = require(name); import('./' + name)")
    ).toMatchObject({
      imports: [],
      incomplete: true
    })
  })
})
