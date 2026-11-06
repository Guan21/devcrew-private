import { expect, it } from 'vitest'
import { requireChildTypecheckBoundary } from './devcrew-local-codex-child-types.mjs'

const evidence = (command) =>
  JSON.stringify({
    type: 'item.completed',
    item: { type: 'command_execution', command, exit_code: 0 }
  })

it.each([
  'pnpm run typecheck:node',
  'corepack.cmd pnpm tc:web',
  'node node_modules/typescript/bin/tsc --noEmit -p config/tsconfig.node.json',
  'pnpm exec tsc --noEmit -p config/tsconfig.tc.web.json',
  'pnpm run build',
  'npm run typecheck'
])('rejects full compilation from the model child: %s', (command) => {
  expect(() => requireChildTypecheckBoundary(evidence(command))).toThrow(/parent CI/)
})

it.each([
  'rg -n typecheck:node package.json',
  'Get-Content config/tsconfig.node.json',
  'node node_modules/vitest/vitest.mjs run src/shared/example.test.ts --maxWorkers=1',
  'git rev-parse HEAD'
])('retains ordinary inspection and focused tests: %s', (command) => {
  expect(() => requireChildTypecheckBoundary(evidence(command))).not.toThrow()
})
