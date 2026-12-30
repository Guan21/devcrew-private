import { createHash } from 'node:crypto'
import { isAbsolute, relative } from 'node:path'

const commandPattern = /^node --test --test-reporter=tap [a-zA-Z0-9_-][\w.-]*\.[cm]?js$/

function standaloneCommand(raw: string) {
  // The Windows app server names the shell even for a single command.
  const wrapped =
    /^"[^"\r\n]*[\\/](?:powershell|pwsh)\.exe" (?:-NoProfile )?-Command (["'])([^"'\r\n]+)\1$/i.exec(
      raw
    )
  const command = wrapped?.[2] ?? raw
  return commandPattern.test(command) ? command : undefined
}

export function tapReceipt(value: unknown, cwd: string | undefined) {
  const item = value as Record<string, unknown> | null
  if (
    !cwd ||
    !item ||
    item.type !== 'commandExecution' ||
    typeof item.id !== 'string' ||
    !item.id ||
    typeof item.cwd !== 'string' ||
    !isAbsolute(item.cwd) ||
    relative(cwd, item.cwd) !== '' ||
    typeof item.command !== 'string' ||
    item.command.length > 2048 ||
    typeof item.exitCode !== 'number' ||
    !Number.isSafeInteger(item.exitCode) ||
    item.status !== (item.exitCode === 0 ? 'completed' : 'failed') ||
    typeof item.aggregatedOutput !== 'string' ||
    item.aggregatedOutput.length > 65536
  ) {
    return
  }
  const command = standaloneCommand(item.command)
  if (!command) {
    return
  }
  const output = item.aggregatedOutput.replaceAll('\r\n', '\n').trim()
  const summary =
    /\n1\.\.(\d+)\n# tests (\d+)\n# suites 0\n# pass (\d+)\n# fail (\d+)\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms [\d.]+$/.exec(
      output
    )
  if (!output.startsWith('TAP version 13\n') || !summary) {
    return
  }
  const [, plan, tests, passed, failed] = summary.map(Number)
  const rows = [...output.matchAll(/^(not )?ok (\d+) - /gm)]
  if (
    !tests ||
    plan !== tests ||
    passed + failed !== tests ||
    rows.length !== tests ||
    rows.some((row, i) => Number(row[2]) !== i + 1) ||
    rows.filter((row) => row[1]).length !== failed ||
    (item.exitCode === 0) !== (failed === 0)
  ) {
    return
  }
  return {
    command,
    exitCode: item.exitCode,
    passed,
    failed,
    outputSha256: createHash('sha256').update(item.aggregatedOutput).digest('hex')
  }
}
