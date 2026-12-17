import ts from 'typescript-api'
import { describe, expect, it } from 'vitest'
import { readExportSurface } from './export-surface'

function surface(source: string, file = 'api.ts') {
  return readExportSurface(ts.createSourceFile(file, source, ts.ScriptTarget.Latest))
}
describe('readExportSurface', () => {
  it('compares exported interfaces and types without comments, source positions or punctuation style', () => {
    const before = surface(
      "export interface User { readonly key: string; group?: 'a'|'b' } export type Flags = User[]"
    )
    expect(before.partial).toBe(false)
    expect(before.entries.map((e) => [e.kind, e.name])).toEqual([
      ['interface', 'User'],
      ['type', 'Flags']
    ])
    expect(
      surface(
        '/* doc */ export interface User{readonly key:string,group?:"a"|"b";} export type Flags=User[];'
      )
    ).toEqual(before)
    expect(
      surface(
        "export interface User { readonly key: string; group: 'a'|'b' } export type Flags = User[]"
      )
    ).not.toEqual(before)
    expect(surface('export type X = A & B')).not.toEqual(surface('export type X = A | B'))
  })
  it('groups and compares overload declarations, ignoring implementation, unrelated functions and default values', () => {
    const api = 'export function f(x:string):string; export function f(x:number):number; '
    const a = surface(`${api}export function f(x:any) {return x} function other(y:boolean){}`)
    expect(a.entries).toHaveLength(1)
    expect(a.partial).toBe(false)
    expect(a).toEqual(surface(`${api}export function f(x:unknown):unknown {throw 1}`))
    expect(a).not.toEqual(surface(api.replace('x:number', 'x:bigint')))
    expect(surface('export function g(x:number=1):void{}')).toEqual(
      surface('export function g(x:number=2):void{alert(x)}')
    )
    expect(surface('export function g(x:number=1):void{}')).not.toEqual(
      surface('export function g(x:number):void{}')
    )
  })
  it('keeps public class fields and method types and excludes private members and implementation text', () => {
    const body =
      'export class Box<T> { #key=1; private cache="private"; static {foo()} getValue():T {throw 1} }'
    const result = surface(body)
    expect(result).toEqual(surface('export class Box<T>{getValue():T{throw 2}}'))
    expect(result).not.toEqual(surface(body.replace('():T', '():T[]')))
    expect(JSON.stringify(result)).not.toMatch(/private|foo|throw|cache/)
    expect(surface('export class X{readonly n:number=1}')).not.toEqual(
      surface('export class X{n:number=1}')
    )
  })
  it('preserves annotated variables and callable expressions, not their runtime values', () => {
    const result = surface("export const token:string='private', run=(x:number):string=>'hidden'")
    expect(result.partial).toBe(false)
    expect(result.entries.map((e) => [e.name, e.kind])).toEqual([
      ['token', 'value'],
      ['run', 'function']
    ])
    expect(JSON.stringify(result)).not.toMatch(/private|hidden/)
    expect(result).not.toEqual(
      surface("export const token:string='private', run=(x:number):number=>1")
    )
  })
  it('labels default exports and named re-exports with their external names', () => {
    const result = surface(
      "export default function local(): void{}; export { A as B } from './types';"
    )
    expect(result.entries.map((e) => [e.name, e.kind])).toEqual([
      ['default', 'function'],
      ['B', 'reexport']
    ])
    expect(result.partial).toBe(true)
    expect(result).not.toEqual(
      surface("export default function local(): void{}; export { A as B } from './else';")
    )
    expect(surface('export enum Color { Red, Green }').entries[0].kind).toBe('enum')
  })
  it.each([
    'export * from "./other"',
    'export const id=make()',
    'export default compute()',
    'export function f(x){return x}',
    'export namespace A {}',
    'export const {x}=obj',
    'export interface Missing {'
  ])('marks unsupported or incomplete surface as partial for %s', (source) => {
    expect(surface(source).partial).toBe(true)
  })
  it('bounds both export count and excess declarations', () => {
    const many = Array.from({ length: 129 }, (_, i) => `export type T${String(i)}= string;`).join(
      '\n'
    )
    const result = surface(many)
    expect(result.partial).toBe(true)
    expect(result.entries).toHaveLength(128)
  })
  it('ignores local names of default exports and never serializes the expression inside a computed base', () => {
    expect(surface('export default function old():string{return "private"}')).toEqual(
      surface('export default function fresh():string{return "also private"}')
    )
    const result = surface("export class X extends wrap('private-marker') { show():void {} }")
    expect(result.partial).toBe(true)
    expect(JSON.stringify(result)).not.toMatch(/private-marker/)
  })
  it('keeps visible names but flags JS inference and computed exports as partial', () => {
    const js = surface('export function run(x){return x}', 'api.js')
    expect(js.entries[0]).toMatchObject({ kind: 'function', name: 'run' })
    expect(js.partial).toBe(true)
    expect(surface('export class X{[run()]() : string {throw 1} }').partial).toBe(true)
  })
  it('does not lose required parameter or return types when a function body changes', () => {
    const one = surface('export function read(id:number):string {throw 1}')
    expect(one.partial).toBe(false)
    expect(one).not.toEqual(surface('export function read(id:string):string {throw 1}'))
    expect(one).not.toEqual(surface('export function read(id:number):number {throw 2}'))
  })
  it('keeps type-only re-exports distinct from value exports and captures inheritance form', () => {
    expect(surface("export {type User} from './api'")).not.toEqual(
      surface("export {User} from './api'")
    )
    expect(surface('export class Page implements Widget {}')).not.toEqual(
      surface('export class Page extends Widget {}')
    )
  })
})
