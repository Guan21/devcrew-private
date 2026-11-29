// A native producer owns the handles; paths and filesystem stats cannot replace custody.
export type SessionProjectRootProducer = Readonly<{
  acquire(root: string): object | null
  inspect(handle: object): string | null
  canonicalPath(handle: object): string | null
  close(handle: object): void
}>

export type SessionProjectRoot = Readonly<{
  identity: string
  canonicalPath: string
  current(): boolean
  close(): void
}>

export function acquireSessionProjectRoot(
  root: string,
  producer: SessionProjectRootProducer | undefined
): SessionProjectRoot | null {
  if (!producer) {
    return null
  }
  let handle: object | null = null
  let retired = false
  const close = (): void => {
    if (retired) {
      return
    }
    retired = true
    if (handle) {
      producer.close(handle)
    }
  }
  try {
    handle = producer.acquire(root.replaceAll('/', '\\'))
    if (!handle) {
      return null
    }
    const identity = producer.inspect(handle)
    const canonicalPath = producer.canonicalPath(handle)
    const spelling = (path: string): string =>
      path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
    if (!identity || !canonicalPath || spelling(root) !== spelling(canonicalPath)) {
      close()
      return null
    }
    return Object.freeze({
      identity,
      canonicalPath,
      current: () => {
        if (retired || !handle) {
          return false
        }
        try {
          if (
            producer.inspect(handle) === identity &&
            producer.canonicalPath(handle) === canonicalPath
          ) {
            return true
          }
        } catch {
          // Inspection failure never preserves authority.
        }
        close()
        return false
      },
      close
    })
  } catch {
    close()
    return null
  }
}
