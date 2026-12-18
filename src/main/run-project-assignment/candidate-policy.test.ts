import { describe, expect, it } from 'vitest'
import { candidatePolicy } from './candidate-policy'

describe('isolated Run assignment candidate policy', () => {
  const allowed = {
    stampedProfile: 'default',
    explicitConfig: true,
    pathsCoherent: true,
    serve: false,
    paired: false,
    remote: false
  }
  it('requires every Main-owned prerequisite, never a development exemption', () => {
    expect(candidatePolicy(allowed)).toBe(true)
    for (const key of ['explicitConfig', 'pathsCoherent'] as const) {
      expect(candidatePolicy({ ...allowed, [key]: false })).toBe(false)
    }
    for (const key of ['serve', 'paired', 'remote'] as const) {
      expect(candidatePolicy({ ...allowed, [key]: true })).toBe(false)
    }
    expect(candidatePolicy({ ...allowed, stampedProfile: undefined })).toBe(false)
    expect(candidatePolicy({ ...allowed, stampedProfile: 'corporate' })).toBe(false)
  })
})
