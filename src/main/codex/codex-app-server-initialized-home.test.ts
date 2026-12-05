import { expect, it } from 'vitest'
import { openCodexAppServerConnection } from './codex-app-server-connection'

it.each([undefined, 'C:/observed-home'])(
  'retains only the home actually named by initialize (%s)',
  async (home) => {
    const result = JSON.stringify(home ? { codexHome: home } : {})
    const source = `require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const message = JSON.parse(line);
    if (message.method === 'initialize') process.stdout.write(JSON.stringify({id:message.id,result:${result}})+'\\n');
  });`
    const connection = await openCodexAppServerConnection({
      command: process.execPath,
      args: ['-e', source],
      env: { CODEX_HOME: 'C:/declared-home' }
    })
    try {
      expect(connection.initializedCodexHome).toBe(home)
      expect(connection.initializedCodexHome).not.toBe('C:/declared-home')
    } finally {
      expect(await connection.close()).toBe(true)
    }
  },
  20_000
)
