import { createRequire } from 'node:module'
import { join, relative } from 'node:path'
import { lstatSync } from 'node:fs'

// Record only the disposable candidate's image counts. Never read command lines or publish PIDs.
export async function measureImages(reader, executable) {
  try {
    if (!reader.isWindowsProcessTableAvailable() || !reader.isWindowsProcessStartTimeAvailable()) {
      return { status: 'unavailable' }
    }
    const rows = await reader.readWindowsProcessIdentityTableFresh()
    if (!rows.some((row) => row.pid === process.pid)) {
      return { status: 'unavailable' }
    }
    const matches = rows.filter((row) => row.name.toLowerCase() === 'devcrew beta.exe')
    if (matches.length > 32) {
      return { status: 'unavailable' }
    }
    const summary = { status: 'observed', installed: 0, elsewhere: 0, unverified: 0 }
    for (const row of matches) {
      const image = await reader.readWindowsProcessImageSnapshot(row.pid, row.creationTimeMs)
      if (image.status !== 'available') {
        summary.unverified++
      } else if (relative(executable, image.imagePath) === '') {
        summary.installed++
      } else {
        summary.elsewhere++
      }
    }
    return summary
  } catch {
    return { status: 'unavailable' }
  }
}

export async function observeResidual(dist, executable, expected, hash) {
  let images = { status: 'unavailable' }
  try {
    const reader = createRequire(import.meta.url)(
      join(dist, 'win-unpacked', 'resources', 'process-snapshot.cjs')
    )
    images = await measureImages(reader, executable)
  } catch {
    /* Preserve the uninstall verdict when image identity is unavailable. */
  }
  let file = 'unverified'
  try {
    const stat = lstatSync(executable, { throwIfNoEntry: false })
    if (!stat) {
      file = 'absent'
    } else if (stat.isFile() && stat.nlink === 1) {
      file = (await hash(executable)) === expected ? 'same' : 'different'
    }
  } catch {
    /* A delete-pending file can become inaccessible. */
  }
  return { images, file }
}
