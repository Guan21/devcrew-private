// Evidence enforcement supplements the child instruction; it is not a shell parser.
export function requireChildTypecheckBoundary(output) {
  const forbidden = [
    /\b(?:pnpm|npm|yarn|bun)(?:\.cmd|\.exe)?\s+(?:(?:run|exec)\s+)?(?:typecheck(?::[\w-]+)?|tc(?::[\w-]+)?|tsc|tsgo|build(?::[\w-]+)?)(?:\s|$)/i,
    /(?:^|[\s"'/\\])(?:tsc|tsgo)(?:\.(?:js|cjs|mjs|exe|cmd))?\s+(?:--?[^\r\n]*|$)/i,
    /node_modules[/\\]typescript[/\\]bin[/\\]tsc(?:\s|["']|$)/i
  ]
  for (const line of output.split(/\r?\n/).filter((value) => value.trim())) {
    const event = JSON.parse(line)
    if (event.item?.type !== 'command_execution') {
      continue
    }
    const command = event.item.command
    if (typeof command === 'string' && forbidden.some((pattern) => pattern.test(command))) {
      throw new Error(
        'Full typechecks belong to parent CI; child command violated the task contract'
      )
    }
  }
}
