import { expect, it } from 'vitest'
import { parseSharedContextV1 } from './context-v1'

it('returns a bounded contract failure for a throwing input prototype trap', () => {
  const input = new Proxy(
    {},
    {
      getPrototypeOf() {
        throw new Error('synthetic prototype failure')
      }
    }
  )
  expect(parseSharedContextV1(input)).toEqual({ ok: false, reason: 'invalid_contract' })
})

it('continues to contain exceptions from an input serializer', () => {
  const input = {
    toJSON() {
      throw new Error('synthetic serializer failure')
    }
  }
  expect(parseSharedContextV1(input)).toEqual({ ok: false, reason: 'invalid_contract' })
})
