import { describe, expect, it } from 'vitest'
import { readSqlSurface } from './sql-surface'

describe('local SQL table observations', () => {
  it('ignores whitespace, comments and bare keyword casing, retaining constraints and literal content', () => {
    const sql =
      "CREATE TABLE items(id INTEGER PRIMARY KEY, price DECIMAL(10,2) CHECK(price >= 0), label TEXT DEFAULT 'a; -- b', UNIQUE(id,label));"
    const result = readSqlSurface(sql)
    expect(result).toMatchObject({ partial: false, entries: [{ kind: 'table', name: 'items' }] })
    expect(
      readSqlSurface(`
      -- CREATE TABLE ignored(x INT);
      create table IF NOT EXISTS items (
        id integer /* CREATE TABLE no(y TEXT); */ primary key,
        price decimal (10, 2) check(price>=0),
        label text default 'a; -- b', unique (id, label)
      )
    `)
    ).toEqual(result)
    for (const [from, to] of [
      ['INTEGER', 'BIGINT'],
      ['UNIQUE(id,label)', 'UNIQUE(label)'],
      ['>=', '>'],
      ['10,2', '12,4'],
      ['a; -- b', 'a; -- c']
    ]) {
      expect(readSqlSurface(sql.replace(from, to)).entries).not.toEqual(result.entries)
    }
  })

  it('keeps quoted identifiers intact, including escaped delimiters and qualified names', () => {
    const result = readSqlSurface(`
      CREATE TABLE "main"."O""rders" ([id] INTEGER, "unit price" REAL);
      CREATE TABLE [test] (value TEXT DEFAULT 'it''s a ; CREATE TABLE fake (n int);');
      CREATE TABLE \`owner\` (user_id INTEGER REFERENCES "main" (id));
    `)
    expect(result.partial).toBe(false)
    expect(result.entries.map((row) => row.name)).toEqual(['main.O"rders', 'test', 'owner'])
  })

  it('does not treat data or comments as DDL and flags partial migrations', () => {
    const result = readSqlSurface(`
      INSERT INTO log VALUES ('one; CREATE TABLE hidden (v int);');
      CREATE TABLE people (name TEXT);
      ALTER TABLE people ADD COLUMN age INTEGER;
      -- CREATE TABLE noise (x TEXT);
      /* another CREATE TABLE noise (x TEXT); */
    `)
    expect(result.partial).toBe(true)
    expect(result.entries.map((row) => row.name)).toEqual(['people'])
    expect(result.entries[0].signature).not.toMatch(/hidden|noise|age/)
    expect(readSqlSurface('-- no DDL\n/* comments */')).toEqual({ entries: [], partial: false })
  })

  it('reports DDL inside ordinary transaction wrappers but leaves the unsupported script partial', () => {
    const result = readSqlSurface('BEGIN TRANSACTION; CREATE TABLE jobs (id INTEGER); COMMIT;')
    expect(result).toMatchObject({ partial: true, entries: [{ name: 'jobs' }] })
  })

  it('does not consume the rest of a file after an ambiguous string boundary', () => {
    const sql = "SELECT 'path\\'; SELECT '; CREATE TABLE nope (id INT);';"
    expect(readSqlSurface(sql)).toEqual({ entries: [], partial: true })
  })

  it.each([
    "SELECT 'unterminated ; CREATE TABLE nope (x int);",
    '/* CREATE TABLE nope(x int);',
    '/* outer /* nested */; CREATE TABLE nope(x int); */',
    'SELECT $$ ; CREATE TABLE nope (x int); $$;',
    'COPY users FROM STDIN; CREATE TABLE nope (x int);',
    'CREATE TABLE nope AS SELECT * FROM other',
    'CREATE TABLE nope (x int,)',
    'CREATE TABLE nope ()',
    'CREATE TABLE nope (x INT',
    'CREATE TABLE nope (x CHAR))',
    'CREATE TABLE "nope (x INT)',
    'CREATE TABLE nope (x TEXT) ENGINE=InnoDB',
    'CREATE TABLE nope (x INT); CREATE TABLE "NOPE"(y INT);',
    'CREATE TABLE nope (x INT); CREATE TABLE nope(y INT); CREATE TABLE nope(z INT);'
  ])('marks gaps or ambiguous declarations without reporting invented tables %#', (sql) => {
    expect(readSqlSurface(sql)).toEqual({ entries: [], partial: true })
  })

  it('limits large inputs and observations', () => {
    const source = Array.from({ length: 129 }, (_, i) => `create table t${i} (id int);`).join('\n')
    const result = readSqlSurface(source)
    expect(result.partial).toBe(true)
    expect(result.entries).toHaveLength(128)
    expect(readSqlSurface(' '.repeat(384 * 1024 + 1))).toEqual({ entries: [], partial: true })
  })
})
