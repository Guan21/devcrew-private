import { setTimeout as delay } from 'node:timers/promises'

const TRANSIENT =
  /unexpected end of JSON input|ECONNRESET|ETIMEDOUT|EAI_AGAIN|TLS handshake timeout|HTTP (?:502|503|504)/i

export async function checksApiRequest(command, root, repository, path = '', method = 'GET', data) {
  const args = [
    'api',
    `repos/${repository}${path}`,
    '--hostname',
    'github.com',
    '--method',
    method,
    '-H',
    'X-GitHub-Api-Version: 2026-03-10'
  ]
  if (data !== undefined) {
    args.push('--input', '-')
  }
  const attempts = method === 'GET' ? 3 : 1
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const output = await command(
        'gh',
        args,
        root,
        data === undefined ? undefined : JSON.stringify(data),
        30_000
      )
      if (!output.trim() && method === 'GET') {
        throw new SyntaxError('Unexpected end of JSON input')
      }
      return output.trim() ? JSON.parse(output) : null
    } catch (error) {
      const detail = error.localOutput ?? error.message
      if (attempt === attempts || !TRANSIENT.test(detail)) {
        error.localOutput = `Dedicated CI ${method} ${path || '/'} failed after ${attempt} attempt(s): ${detail}`
        throw error
      }
      await delay(attempt * 1000)
    }
  }
}
