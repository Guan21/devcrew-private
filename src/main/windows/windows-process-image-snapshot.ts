type NativeImageSnapshot = { pid: number; creationTimeMs: number; imagePath: string }
export type WindowsProcessImageQuery = (
  callback: (snapshot: NativeImageSnapshot | undefined) => void,
  pid: number
) => void
export type WindowsProcessImageSnapshot =
  | ({ status: 'available' } & NativeImageSnapshot)
  | { status: 'unavailable'; reason: string }
type ImageProvider = {
  getProcessImageSnapshot?: WindowsProcessImageQuery
  supportedProcessDataFlags?: number
}
type NativeRead = <T>(
  invoke: (receive: (value: T | undefined) => void) => void
) => Promise<T | undefined>

// The unified table owns loading, serialization and deadlines; this only projects one image query.
export async function queryWindowsProcessImage(
  pid: number,
  expectedCreationTimeMs: number,
  load: () => ImageProvider | null,
  read: NativeRead
): Promise<WindowsProcessImageSnapshot> {
  if (
    !Number.isInteger(pid) ||
    pid <= 0 ||
    pid > 0xffffffff ||
    !Number.isSafeInteger(expectedCreationTimeMs) ||
    expectedCreationTimeMs <= 0
  ) {
    return { status: 'unavailable', reason: 'invalid-identity' }
  }
  try {
    const native = load()
    if (
      typeof native?.getProcessImageSnapshot !== 'function' ||
      ((native.supportedProcessDataFlags ?? 0) & 8) === 0
    ) {
      return { status: 'unavailable', reason: 'unsupported' }
    }
    const snapshot = await read<NativeImageSnapshot>((receive) =>
      native.getProcessImageSnapshot!(receive, pid)
    )
    if (
      snapshot?.pid !== pid ||
      snapshot.creationTimeMs !== expectedCreationTimeMs ||
      typeof snapshot.imagePath !== 'string' ||
      !snapshot.imagePath
    ) {
      return { status: 'unavailable', reason: 'identity-or-image-unavailable' }
    }
    return {
      status: 'available',
      pid,
      creationTimeMs: snapshot.creationTimeMs,
      imagePath: snapshot.imagePath
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    return {
      status: 'unavailable',
      reason: message.includes('timed out')
        ? 'timed-out'
        : message.includes('wedged')
          ? 'wedged'
          : 'query-failed'
    }
  }
}
