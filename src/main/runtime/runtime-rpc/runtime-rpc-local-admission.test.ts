import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../orca-runtime'
import { defineMethod } from '../rpc/core'
import { OrcaRuntimeRpcServer } from '../runtime-rpc'

it('marks only authenticated socket requests, never caller-supplied fields', async () => {
  const method = defineMethod({
    name: 'test.localAdmission',
    params: null,
    handler: (_, context) => context.authenticatedLocalSocket === true
  })
  const server = new OrcaRuntimeRpcServer({
    runtime: { getRuntimeId: () => 'runtime-1' } as unknown as OrcaRuntimeService,
    userDataPath: tmpdir(),
    methods: [method]
  })
  const request = {
    id: 'local-check',
    authToken: server['authToken'],
    method: method.name,
    authenticatedLocalSocket: true,
    params: { authenticatedLocalSocket: true }
  }
  const denied = await server['handleMessage'](JSON.stringify({ ...request, authToken: 'wrong' }))
  expect(denied).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  expect(await server['dispatcher'].dispatch(request)).toMatchObject({ ok: true, result: false })
  expect(await server['handleMessage'](JSON.stringify(request))).toMatchObject({
    ok: true,
    result: true
  })
})
