export function candidatePolicy(input: {
  stampedProfile: unknown
  explicitConfig: boolean
  pathsCoherent: boolean
  serve: boolean
  paired: boolean
  remote: boolean
}): boolean {
  return (
    input.stampedProfile === 'default' &&
    input.explicitConfig &&
    input.pathsCoherent &&
    !input.serve &&
    !input.paired &&
    !input.remote
  )
}
