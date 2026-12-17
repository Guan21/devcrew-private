import { it, expect } from 'vitest'
import { compareContracts, contractEvents, fingerprintSurface } from './contract-snapshot'
import { parseModule } from './architecture-graph'
import { readExportSurface } from './export-surface'
import { readSqlSurface } from './sql-surface'
import { parseDevelopmentEventReplay } from '../../../../shared/development-event-schema'
async function tsFile(content: string) {
  let result: ReturnType<typeof fingerprintSurface> | undefined
  parseModule('api.ts', content, (file) => {
    result = fingerprintSurface('api.ts', readExportSurface(file))
  })
  return result!
}
it('compares opaque signatures and emits only one scope-local observation per changed file', async () => {
  const base = await tsFile(
    'export interface Order {id:string};export type Id=string;export function read(x:string):number{return 0}'
  )
  const changed = await tsFile(
    'export interface Order {id:number};export type Id=number;export function read(x:string):number{return 2}'
  )
  const db = (type: string) =>
    fingerprintSurface(
      'db.sql',
      readSqlSurface(`CREATE TABLE orders(id ${type}, label TEXT DEFAULT 'private-default');`)
    )
  const after = [changed, await db('TEXT')]
  expect(JSON.stringify(after)).not.toMatch(/private-default|signature|return 2/)
  const result = compareContracts([base, await db('INTEGER')], after)
  expect(result.changes.map((c) => c.name)).toEqual(['Id', 'Order', 'orders'])
  expect(result.partial).toBe(false)
  const events = contractEvents(result.changes)
  expect(events).toHaveLength(2)
  expect(events[0]).toMatchObject({
    source: 'local-contract-scan',
    eventType: 'file.changed',
    payload: { path: 'api.ts', metadata: { changedDeclarations: 2 } }
  })
  expect(JSON.stringify(events)).not.toMatch(/Order|orders|private-|taskId|sessionId|hash/)
  expect(parseDevelopmentEventReplay(JSON.parse(JSON.stringify(events)))).toEqual({
    ok: true,
    events
  })
})
it('does not report missing files or partial declarations as removals', async () => {
  const base = await tsFile('export interface A{};export type B = string')
  const after = await tsFile('export interface A{v:number};export interface C{}')
  expect(compareContracts([base], [])).toMatchObject({ partial: true, changes: [] })
  expect(compareContracts([], [after])).toMatchObject({ partial: true, changes: [] })
  expect(
    compareContracts([base], [{ ...after, partial: true }]).changes.map((c) => c.name)
  ).toEqual(['A'])
  expect(compareContracts([base], [after]).changes.map((c) => c.action)).toEqual([
    'changed',
    'removed',
    'added'
  ])
})
it('ignores formatting and implementation-only edits', async () => {
  const a = await tsFile('export function order(id:number):string {return String(id)}')
  const b = await tsFile('/* changed */export function order( id : number ) : string {return ""}')
  expect(compareContracts([a], [b]).changes).toEqual([])
})
