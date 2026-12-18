type Table = { name: string; kind: 'table'; signature: string }
const maxTables = 128
const bare = /^[\p{L}_][\p{L}\p{N}_$]*$/u
const quotes: Record<string, string> = { "'": "'", '"': '"', '`': '`', '[': ']' }

function quotedEnd(source: string, start: number, close: string) {
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === close) {
      if (source[i + 1] !== close) {
        return i + 1
      }
      i++
    } else if (source[i] === '\\' && source[i + 1] === close) {
      // Backslash quoting depends on the SQL dialect and session settings.
      return -1
    }
  }
  return -1
}

function identifier(token: string | undefined): string | undefined {
  if (!token) {
    return
  }
  if (bare.test(token)) {
    return token
  }
  const close = quotes[token[0]]
  if (close && close !== "'") {
    const value = token.slice(1, -1).replaceAll(close + close, close)
    if (value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value)) {
      return value
    }
  }
  return undefined
}

// Syntactic CREATE TABLE comparison only. Never infer a final database from a migration.
function table(tokens: string[]): Table | undefined {
  const lower = tokens.map((t) => (bare.test(t) ? t.toLowerCase() : t))
  if (lower[0] !== 'create' || lower[1] !== 'table') {
    return
  }
  let index = lower.slice(2, 5).join(' ') === 'if not exists' ? 5 : 2
  let name = identifier(tokens[index++])
  if (!name) {
    return
  }
  if (tokens[index] === '.') {
    const child = identifier(tokens[index + 1])
    if (!child) {
      return
    }
    name += `.${child}`
    index += 2
  }
  if (name.length > 256 || tokens[index] !== '(' || tokens.at(-1) !== ')') {
    return
  }
  let depth = 0
  let start = index + 1
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i]
    if (depth === 0 && (token === ',' || token === ')')) {
      if (i === start || !identifier(tokens[start]) || (token === ')' && i !== tokens.length - 1)) {
        return
      }
      start = i + 1
    } else if (token === '(') {
      depth++
    } else if (token === ')') {
      depth--
    }
  }
  if (depth || start !== tokens.length) {
    return
  }
  return { name, kind: 'table', signature: JSON.stringify(lower.slice(index)) }
}

// A data stream, routine or custom delimiter can hide semicolons; stop on unknown wrappers.
function canSkip(tokens: string[]) {
  return (
    /^(?:select|insert|update|delete|alter|drop|pragma|commit|rollback)$/i.test(tokens[0]) ||
    /^create (table|index)$/i.test(tokens.slice(0, 2).join(' ')) ||
    (tokens.length <= 3 &&
      /^begin(?: (deferred|immediate|exclusive))?(?: transaction)?$/i.test(tokens.join(' ')))
  )
}

export function readSqlSurface(source: string): { entries: Table[]; partial: boolean } {
  if (source.length > 384 * 1024 || source.includes('\0') || !source.isWellFormed()) {
    return { entries: [], partial: true }
  }
  const entries = new Map<string, Table>()
  const seen = new Set<string>()
  let partial = false
  const token = /\s+|--[^\r\n]*|\/\*|[\p{L}_][\p{L}\p{N}_$]*|[0-9]+|<>|>=|<=|!=|==|\|\||./uy
  let statement: string[] = []
  // A final statement may omit its terminator or end with a line comment.
  const input = `${source}\n;`
  while (token.lastIndex < input.length) {
    const start = token.lastIndex
    const word = token.exec(input)?.[0]
    if (!word) {
      partial = true
      break
    }
    if (word === ';') {
      if (!statement.length) {
        continue
      }
      const current = statement
      statement = []
      const entry = table(current)
      if (!entry) {
        partial = true
        if (!canSkip(current)) {
          break
        }
        continue
      }
      const key = entry.name.toLowerCase()
      if (seen.has(key)) {
        partial = true
        entries.delete(key)
      } else if (seen.size < maxTables) {
        seen.add(key)
        entries.set(key, entry)
      } else {
        partial = true
      }
    } else if (word === '/*') {
      const close = source.indexOf('*/', token.lastIndex)
      if (
        close === -1 ||
        source.slice(token.lastIndex, close).includes('/*') ||
        source[token.lastIndex] === '!'
      ) {
        partial = true
        break
      }
      token.lastIndex = close + 2
    } else if (word.startsWith('--') || /^\s/.test(word)) {
      continue
    } else if (Object.hasOwn(quotes, word)) {
      const close = quotedEnd(source, start, quotes[word])
      if (close === -1) {
        partial = true
        break
      }
      statement.push(source.slice(start, close))
      token.lastIndex = close
    } else if (word === '$' || word === '#' || word === '\\') {
      partial = true
      break
    } else {
      statement.push(word)
    }
  }
  return { entries: [...entries.values()], partial }
}
