import { SESSION_NATIVE_BUILD_MARKER } from '../../src/shared/session-native-build-contract.ts'

if (process.platform !== 'win32') {
  throw new Error('Isolated native development builds require Windows')
}
if (process.env.ORCA_BUILD_PROFILE && process.env.ORCA_BUILD_PROFILE !== 'default') {
  throw new Error('Isolated native development builds require the default product profile')
}

process.env.ORCA_BUILD_PROFILE = 'default'
process.env.ORCA_ISOLATED_NATIVE_BUILD = SESSION_NATIVE_BUILD_MARKER
await import('./run-electron-vite-build.mjs')
