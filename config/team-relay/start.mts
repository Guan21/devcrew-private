import { readFileSync } from 'node:fs'
import { createTeamRelay } from './server.ts'

const [keyPath, certPath, value = '8443'] = process.argv.slice(2)
const port = Number(value)
if (!keyPath || !certPath || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('Usage: node config/team-relay/start.mts <key.pem> <cert.pem> [port]')
}
const endpoint = `https://127.0.0.1:${port}`
const server = createTeamRelay({
  endpoint,
  key: readFileSync(keyPath),
  cert: readFileSync(certPath)
})
server.listen(port, '127.0.0.1', () =>
  process.stdout.write(`DevCrew Team Relay PoC listening on ${endpoint}\n`)
)
