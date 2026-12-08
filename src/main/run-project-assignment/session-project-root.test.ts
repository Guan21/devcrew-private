import { describe, expect, it, vi } from 'vitest'
import { acquireSessionProjectRoot } from './session-project-root'

describe('session Project root custody', () => {
  it('passes Windows separators to native custody without removing traversal', () => {
    const acquire = vi.fn((path: string) => (path === 'E:\\workspace' ? {} : null))
    const producer = {
      acquire,
      inspect: () => 'physical',
      canonicalPath: () => 'E:\\workspace',
      close: vi.fn()
    }
    const root = acquireSessionProjectRoot('E:/workspace', producer, 'win32')
    expect(root?.current()).toBe(true)
    root?.close()
    expect(acquireSessionProjectRoot('E:/parent/../workspace', producer, 'win32')).toBeNull()
    expect(acquire).toHaveBeenLastCalledWith('E:\\parent\\..\\workspace')
  })
  it('preserves POSIX separators and rejects a case alias', () => {
    const acquire = vi.fn(() => ({})),
      close = vi.fn()
    const producer = {
      acquire,
      inspect: () => 'dev:inode',
      canonicalPath: () => '/Users/Owner/Project',
      close
    }
    const root = acquireSessionProjectRoot('/Users/Owner/Project', producer, 'darwin')
    expect(root?.current()).toBe(true)
    expect(acquire).toHaveBeenCalledWith('/Users/Owner/Project')
    root?.close()
    expect(acquireSessionProjectRoot('/users/owner/project', producer, 'darwin')).toBeNull()
  })
  it('fails closed without the Windows native producer', () => {
    expect(acquireSessionProjectRoot('E:\\workspace', undefined)).toBeNull()
  })

  it('rejects drive aliases or alternate paths that do not name the held canonical root', () => {
    const close = vi.fn()
    expect(
      acquireSessionProjectRoot('Q:\\workspace', {
        acquire: () => ({}),
        inspect: () => 'physical',
        canonicalPath: () => 'E:\\workspace',
        close
      })
    ).toBeNull()
    expect(close).toHaveBeenCalledOnce()
  })

  it('retires after physical identity changes and never revives', () => {
    const close = vi.fn()
    const inspect = vi.fn().mockReturnValueOnce('volume:file').mockReturnValueOnce(null)
    const root = acquireSessionProjectRoot('E:\\workspace', {
      acquire: () => ({}),
      inspect,
      canonicalPath: () => 'E:\\workspace',
      close
    })
    expect(root?.identity).toBe('volume:file')
    expect(root?.current()).toBe(false)
    inspect.mockReturnValue('volume:file')
    expect(root?.current()).toBe(false)
    root?.close()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('closes a producer handle when initial verification fails', () => {
    const close = vi.fn()
    expect(
      acquireSessionProjectRoot('E:\\workspace', {
        acquire: () => ({}),
        inspect: () => null,
        canonicalPath: () => null,
        close
      })
    ).toBeNull()
    expect(close).toHaveBeenCalledTimes(1)
  })
})
