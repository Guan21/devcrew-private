import ts from 'typescript-api'

export type ParsedModule = {
  path: string
  imports: string[]
  symbols: { name: string; kind: string; line: number }[]
  incomplete: boolean
}

export type ArchitectureNode = ParsedModule & {
  dependencies: string[]
  dependents: string[]
  unresolved: string[]
}

export function parseModule(
  path: string,
  source: string,
  inspect?: (file: ts.SourceFile) => void
): ParsedModule {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest)
  inspect?.(file)
  const imports = new Set<string>()
  const symbols: ParsedModule['symbols'] = []
  // TypeScript attaches syntax diagnostics to parsed files outside its public declarations.
  let incomplete = Boolean(
    (file as ts.SourceFile & { parseDiagnostics?: unknown[] }).parseDiagnostics?.length
  )

  function addImport(specifier: ts.Node | undefined) {
    if (specifier && ts.isStringLiteralLike(specifier)) {
      imports.add(specifier.text)
    } else {
      incomplete = true
    }
  }

  function addSymbol(name: ts.Node, kind: string) {
    if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name)) {
      const line = file.getLineAndCharacterOfPosition(name.getStart(file)).line + 1
      symbols.push({ name: name.text, kind, line })
    }
  }

  function visit(node: ts.Node): void {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      addImport(node.moduleSpecifier)
    } else if (ts.isExternalModuleReference(node)) {
      addImport(node.expression)
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      addImport(node.argument.literal)
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      addImport(node.arguments[0])
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      addSymbol(node.name, 'function')
    } else if (ts.isClassDeclaration(node) && node.name) {
      addSymbol(node.name, 'class')
    } else if (ts.isMethodDeclaration(node)) {
      addSymbol(node.name, 'method')
    } else if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) {
        addSymbol(node.name, 'function')
      } else if (ts.isClassExpression(node.initializer)) {
        addSymbol(node.name, 'class')
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(file)
  return { path, imports: [...imports], symbols, incomplete }
}

const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']
const sourceExtensions = new Map([
  ['.js', ['.ts', '.tsx']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts']],
  ['.cjs', ['.cts']]
])

function resolveRelative(path: string, specifier: string, nodes: Map<string, ArchitectureNode>) {
  const parts = path.split('/')
  parts.pop()
  for (const segment of specifier.split('/')) {
    if (segment === '..') {
      if (!parts.pop()) {
        return undefined
      }
    } else if (segment && segment !== '.') {
      parts.push(segment)
    }
  }
  const base = parts.join('/')
  const directoryOnly = /(?:^|\/)\.{0,2}$/.test(specifier)
  if (!directoryOnly) {
    if (nodes.has(base)) {
      return nodes.get(base)
    }
    const suffix = base.slice(base.lastIndexOf('.'))
    for (const extension of sourceExtensions.get(suffix) ?? []) {
      const target = nodes.get(base.slice(0, -suffix.length) + extension)
      if (target) {
        return target
      }
    }
  }
  const index = base ? `${base}/index` : 'index'
  for (const stem of directoryOnly ? [index] : [base, index]) {
    for (const extension of extensions) {
      const target = nodes.get(stem + extension)
      if (target) {
        return target
      }
    }
  }
  return undefined
}

export function buildArchitectureGraph(modules: ParsedModule[]): ArchitectureNode[] {
  const nodes = new Map<string, ArchitectureNode>()
  for (const module of modules) {
    nodes.set(module.path, { ...module, dependencies: [], dependents: [], unresolved: [] })
  }
  for (const node of nodes.values()) {
    const dependencies = new Set<string>()
    for (const specifier of node.imports) {
      if (!/^\.{1,2}(?:\/|$)/.test(specifier)) {
        continue
      }
      const target = resolveRelative(node.path, specifier, nodes)
      if (!target) {
        node.unresolved.push(specifier)
      } else if (!dependencies.has(target.path)) {
        dependencies.add(target.path)
        target.dependents.push(node.path)
      }
    }
    node.dependencies = [...dependencies]
  }
  return [...nodes.values()]
}
