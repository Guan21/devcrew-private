import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  inspectPrivateWorkflow,
  inventoryPrivateWorkflows,
  summarizePrivateWorkflows,
  triggerNames
} from './audit-private-actions-workflows.mjs'

describe('private GitHub Actions source inventory (offline only)', () => {
  const directories = []
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('recognizes workflow events in YAML mapping, sequence and scalar forms', () => {
    expect(triggerNames({ pull_request: {}, workflow_dispatch: null })).toEqual([
      'pull_request',
      'workflow_dispatch'
    ])
    expect(triggerNames(['push', 'workflow_dispatch'])).toEqual([
      'push',
      'workflow_dispatch'
    ])
    expect(triggerNames('workflow_dispatch')).toEqual(['workflow_dispatch'])
    expect(triggerNames(null)).toEqual([])
  })

  it('flags automatic PR execution even when read-only token permissions are explicit', () => {
    const workflow = inspectPrivateWorkflow(
      'pr.yml',
      [
        'name: PR',
        'on:',
        '  pull_request:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  test:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - run: echo offline'
      ].join('\n')
    )
    expect(workflow.events).toEqual(['pull_request'])
    expect(workflow.flags.automaticTrigger).toBe(true)
    expect(workflow.flags.tokenWrite).toBe(false)
    expect(workflow.flags.unknownDefaultTokenPermissions).toBe(false)
    expect(workflow.needsManualReview).toBe(true)
  })

  it('identifies OIDC, write grants, secret references and privileged event', () => {
    const workflow = inspectPrivateWorkflow(
      'deploy.yml',
      [
        'name: Production',
        'on:',
        '  pull_request_target:',
        '  workflow_dispatch:',
        'jobs:',
        '  deploy:',
        '    permissions:',
        '      id-token: write',
        '      contents: write',
        '    environment: production',
        '    runs-on: [self-hosted, linux]',
        '    steps:',
        '      - run: echo ${{ secrets.DEPLOY_TOKEN }}'
      ].join('\n')
    )
    expect(workflow.writeScopes).toEqual(['contents', 'id-token'])
    expect(workflow.flags).toMatchObject({
      automaticTrigger: true,
      privilegedTrigger: true,
      tokenWrite: true,
      oidcWrite: true,
      secretReference: true,
      environment: true,
      selfHostedRunner: true,
      unknownDefaultTokenPermissions: false
    })
  })

  it('flags inherited credentials on reusable workflows without calling them', () => {
    const workflow = inspectPrivateWorkflow(
      'child.yml',
      [
        'on:',
        '  workflow_call:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  child:',
        '    runs-on: ubuntu-latest',
        '    secrets: inherit'
      ].join('\n')
    )
    expect(workflow.flags.inheritedSecrets).toBe(true)
    expect(workflow.flags.reusableWorkflow).toBe(true)
    expect(workflow.flags.automaticTrigger).toBe(false)
  })

  it('fails closed on missing triggers or malformed YAML', () => {
    expect(() => inspectPrivateWorkflow('broken.yml', 'jobs: {}')).toThrow(
      'trigger is missing'
    )
    expect(() => inspectPrivateWorkflow('malformed.yml', 'on: [')).toThrow()
  })

  it('inventories sorted fixture files and summarizes without reading any network or secrets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'devcrew-private-actions-'))
    directories.push(dir)
    writeFileSync(
      join(dir, 'b.yaml'),
      'on:\n  schedule:\n    - cron: "15 1 * * *"\npermissions: read-all\njobs: {}\n'
    )
    writeFileSync(
      join(dir, 'a.yml'),
      'on: workflow_dispatch\npermissions:\n  contents: read\njobs: {}\n'
    )
    writeFileSync(join(dir, 'ignored.txt'), 'on: push\n')
    const workflows = inventoryPrivateWorkflows(dir)
    expect(workflows.map((workflow) => workflow.file)).toEqual(['a.yml', 'b.yaml'])
    expect(summarizePrivateWorkflows(workflows)).toMatchObject({
      workflowFiles: 2,
      needingManualReview: 1,
      eventCounts: { schedule: 1, workflow_dispatch: 1 }
    })
  })
})
