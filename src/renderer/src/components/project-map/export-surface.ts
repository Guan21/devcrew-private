import ts from 'typescript-api'

type ExportKind = 'function' | 'interface' | 'type' | 'class' | 'value' | 'enum' | 'reexport'
export type ExportSurface = {
  entries: { name: string; kind: ExportKind; signature: string }[]
  partial: boolean
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind) {
  return ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((mod) => mod.kind === kind)
}

// Worker only. Signatures can contain literal types and must be hashed before leaving the worker.
export function readExportSurface(file: ts.SourceFile): ExportSurface {
  const entries: ExportSurface['entries'] = []
  const indexed = new Map<string, number>()
  let partial =
    /\.[cm]?jsx?$/i.test(file.fileName) ||
    Boolean((file as ts.SourceFile & { parseDiagnostics?: unknown[] }).parseDiagnostics?.length)
  let budget = 50000

  // Structural tokens discard formatting without removing spaces inside string literal types.
  function shape(node: ts.Node, depth = 0): unknown {
    if (--budget < 0 || depth > 96) {
      throw new RangeError('Declaration limit')
    }
    const parts: unknown[] = [node.kind]
    if (ts.isHeritageClause(node)) {
      parts.push(node.token)
    }
    if (ts.isTypeOperatorNode(node)) {
      parts.push(node.operator)
    }
    if (
      ts.isIdentifier(node) ||
      ts.isStringLiteralLike(node) ||
      ts.isNumericLiteral(node) ||
      ts.isTemplateLiteralToken(node) ||
      ts.isBigIntLiteral(node)
    ) {
      parts.push(node.text)
    }
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isGetAccessorDeclaration(node)) &&
      !node.type
    ) {
      partial = true
    }
    if (ts.isParameter(node) || ts.isPropertyDeclaration(node)) {
      if (!node.type) {
        partial = true
      }
      if (node.initializer && ts.isParameter(node)) {
        parts.push('default')
      }
    }
    if (
      (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) &&
      node.heritageClauses?.length
    ) {
      partial = true
    }
    ts.forEachChild(node, (child) => {
      if (
        ts.isIdentifier(child) &&
        (ts.isFunctionDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isInterfaceDeclaration(node)) &&
        child === node.name &&
        hasModifier(node, ts.SyntaxKind.DefaultKeyword)
      ) {
        return
      }
      if (
        ts.isCallExpression(child) ||
        ts.isNewExpression(child) ||
        ts.isElementAccessExpression(child)
      ) {
        partial = true
        return
      }
      if (
        ts.isBlock(child) ||
        ts.isClassStaticBlockDeclaration(child) ||
        ts.isSemicolonClassElement(child) ||
        ts.isDecorator(child)
      ) {
        return
      }
      if (
        ts.isClassDeclaration(node) &&
        ts.isClassElement(child) &&
        (hasModifier(child, ts.SyntaxKind.PrivateKeyword) ||
          (child.name && ts.isPrivateIdentifier(child.name)))
      ) {
        return
      }
      if (
        (ts.isParameter(node) || ts.isPropertyDeclaration(node) || ts.isEnumMember(node)) &&
        child === node.initializer
      ) {
        if (ts.isEnumMember(node)) {
          if (ts.isNumericLiteral(child) || ts.isStringLiteral(child)) {
            parts.push(shape(child, depth + 1))
          } else {
            partial = true
          }
        }
        return
      }
      if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && child === node.body) {
        return
      }
      if (
        ts.isComputedPropertyName(child) ||
        ts.isObjectBindingPattern(child) ||
        ts.isArrayBindingPattern(child)
      ) {
        partial = true
        return
      }
      if (
        child.kind === ts.SyntaxKind.ExportKeyword ||
        child.kind === ts.SyntaxKind.DeclareKeyword ||
        child.kind === ts.SyntaxKind.DefaultKeyword
      ) {
        return
      }
      parts.push(shape(child, depth + 1))
    })
    return parts
  }

  function add(name: string, kind: ExportKind, node: ts.Node, prefix = '') {
    const key = `${kind}:${name}`
    const previous = indexed.get(key)
    if (previous !== undefined && ts.isFunctionDeclaration(node) && node.body) {
      return
    }
    if (!name || name.length > 256 || !name.isWellFormed() || /[\p{Cc}\p{Cf}]/u.test(name)) {
      partial = true
      return
    }
    if (previous === undefined && entries.length >= 128) {
      throw new RangeError('Export limit')
    }
    const signature = JSON.stringify([prefix, shape(node)])
    if (previous !== undefined) {
      entries[previous].signature += `\n${signature}`
    } else {
      indexed.set(key, entries.length)
      entries.push({ name, kind, signature })
    }
  }

  try {
    for (const node of file.statements) {
      if (ts.isExportDeclaration(node)) {
        partial = true
        const source =
          node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
            ? node.moduleSpecifier.text
            : ''
        if (source.length > 512) {
          continue
        }
        if (node.exportClause && ts.isNamedExports(node.exportClause)) {
          for (const item of node.exportClause.elements) {
            add(
              item.name.text,
              'reexport',
              item,
              JSON.stringify([source, node.isTypeOnly || item.isTypeOnly])
            )
          }
        } else if (node.exportClause) {
          add(node.exportClause.name.text, 'reexport', node.exportClause, source)
        }
        continue
      }
      if (ts.isExportAssignment(node)) {
        partial = true
        if (ts.isIdentifier(node.expression)) {
          add('default', 'reexport', node.expression)
        }
        continue
      }
      if (!hasModifier(node, ts.SyntaxKind.ExportKeyword)) {
        continue
      }
      const isDefault = hasModifier(node, ts.SyntaxKind.DefaultKeyword)
      if (ts.isVariableStatement(node)) {
        const mode = node.declarationList.flags & ts.NodeFlags.Const ? 'const' : 'mutable'
        for (const d of node.declarationList.declarations) {
          if (!ts.isIdentifier(d.name)) {
            partial = true
            continue
          }
          if (d.type) {
            add(d.name.text, 'value', d.type, mode)
          } else if (
            d.initializer &&
            (ts.isFunctionExpression(d.initializer) || ts.isArrowFunction(d.initializer))
          ) {
            add(d.name.text, 'function', d.initializer, mode)
          } else {
            partial = true
            add(d.name.text, 'value', d.name, mode)
          }
        }
      } else if (ts.isFunctionDeclaration(node)) {
        add(isDefault ? 'default' : (node.name?.text ?? ''), 'function', node)
      } else if (ts.isClassDeclaration(node)) {
        add(isDefault ? 'default' : (node.name?.text ?? ''), 'class', node)
      } else if (ts.isInterfaceDeclaration(node)) {
        add(isDefault ? 'default' : node.name.text, 'interface', node)
      } else if (ts.isTypeAliasDeclaration(node)) {
        add(node.name.text, 'type', node)
      } else if (ts.isEnumDeclaration(node)) {
        add(node.name.text, 'enum', node)
      } else {
        partial = true
      }
    }
  } catch {
    partial = true
  }
  return { entries, partial }
}
