import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { runProcess } from '../../shared/child-process/run-process'

// Engine/IPC integration only: the catalog and confirmation are controlled fixtures.
it.skipIf(process.platform !== 'win32')(
  'fences a real hidden sandboxed Electron document across reload',
  async () => {
    const artifactRoot = resolve(process.env.ORCA_TEST_ARTIFACTS ?? tmpdir())
    mkdirSync(artifactRoot, { recursive: true })
    const root = mkdtempSync(join(artifactRoot, 'assignment-electron-'))
    const output = join(root, 'result.json')
    const preload = join(root, 'preload.cjs')
    const document = join(root, 'index.html')
    writeFileSync(document, '<!doctype html><title>Assignment IPC acceptance fixture</title>')
    writeFileSync(
      preload,
      `const { contextBridge, ipcRenderer } = require('electron');
    contextBridge.exposeInMainWorld('assignment', {
      select: value => ipcRenderer.invoke('test-assignment:select', value),
      mutate: value => ipcRenderer.invoke('test-assignment:mutate', value)
    });`
    )
    const controller = join(process.cwd(), 'src/main/run-project-assignment/controller.ts')
    const database = join(process.cwd(), 'src/main/runtime/orchestration/db.ts')
    const ledger = join(
      process.cwd(),
      'src/main/runtime/orchestration/db/run-project-assignment-ledger.ts'
    )
    const schema = join(
      process.cwd(),
      'src/main/runtime/orchestration/db/run-project-assignment-schema.ts'
    )
    await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'ts',
        contents: `
      import { app, BrowserWindow, ipcMain } from 'electron';
      import { writeFileSync } from 'node:fs';
      import { RunAssignmentController } from ${JSON.stringify(controller)};
      import { OrchestrationDb } from ${JSON.stringify(database)};
      import { RunProjectAssignmentLedger } from ${JSON.stringify(ledger)};
      import { installRunProjectAssignmentSchema } from ${JSON.stringify(schema)};
      app.setPath('userData', ${JSON.stringify(join(root, 'userData'))});
      let window, db;
      const restart = process.env.ASSIGNMENT_FIXTURE_PHASE === 'restart';
      const stage = value => writeFileSync(${JSON.stringify(join(root, 'stage.json'))}, JSON.stringify({ restart, stage: value }));
      const fatal = error => {
        writeFileSync(${JSON.stringify(join(root, 'exception.txt'))}, String(error?.stack ?? error));
        console.error(error); app.exit(1);
      };
      process.on('uncaughtException', fatal);
      process.on('unhandledRejection', fatal);
      stage('waiting-ready');
      const finish = (result) => {
        writeFileSync(restart ? ${JSON.stringify(join(root, 'restart.json'))} : ${JSON.stringify(output)}, JSON.stringify(result));
        stage('destroying-window');
        if (window && !window.isDestroyed()) window.destroy();
        stage('closing-database'); db?.close();
        stage('exiting'); app.exit(result.error ? 1 : 0);
      };
      app.whenReady().then(async () => {
        stage('ready');
        db = new OrchestrationDb(${JSON.stringify(join(root, 'orchestration.db'))});
        installRunProjectAssignmentSchema(db.db);
        const run = restart
          ? db.getRun(db.db.prepare('SELECT id FROM runs LIMIT 1').get().id)
          : db.createRun({ objective: 'fixture only', coordinatorHandle: 'fixture', coordinatorPaneKey: 'fixture' });
        const storage = new RunProjectAssignmentLedger(db.db);
        let confirmations = 0;
        window = new BrowserWindow({ show: false, webPreferences: {
          sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
          preload: ${JSON.stringify(preload)}
        }});
        const authority = new RunAssignmentController({ window,
          exactURL: ${JSON.stringify(pathToFileURL(document).href)}, enabled: () => true,
          profile: 'isolated-development', ledger: storage,
          listRunIds: () => [run.id], inspectRun: id => id === run.id ? 'fixture-local' : null,
          projects: () => [{ id: 'project', label: 'Fixture Project' }],
          subscribeCatalog: () => () => {}, confirm: async () => { confirmations++; return true; }
        });
        ipcMain.handle('test-assignment:select', (event, value) => authority.select(event, value));
        ipcMain.handle('test-assignment:mutate', (event, value) => authority.mutate(event, value));
        await window.loadFile(${JSON.stringify(document)});
        stage('loaded');
        if (restart) {
          const selection = await window.webContents.executeJavaScript(
            'window.assignment.select(' + JSON.stringify({runId: run.id, projectId: null}) + ')');
          const revoked = await window.webContents.executeJavaScript(
            'window.assignment.mutate(' + JSON.stringify({selectionId: selection.selectionId, action: 'revoke'}) + ')');
          finish({ selection, revoked, confirmations, revision: storage.state(run.id).revision });
          return;
        }
        const selected = await window.webContents.executeJavaScript(
          'window.assignment.select(' + JSON.stringify({runId: run.id, projectId: 'project'}) + ')');
        const committed = await window.webContents.executeJavaScript(
          'window.assignment.mutate(' + JSON.stringify({selectionId: selected.selectionId, action: 'assign'}) + ')');
        const stale = await window.webContents.executeJavaScript(
          'window.assignment.select(' + JSON.stringify({runId: run.id, projectId: null}) + ')');
        await window.loadFile(${JSON.stringify(document)});
        let staleDenied = false;
        try { await window.webContents.executeJavaScript(
          'window.assignment.mutate(' + JSON.stringify({selectionId: stale.selectionId, action: 'revoke'}) + ')');
        } catch { staleDenied = true; }
        const prefs = window.webContents.getLastWebPreferences();
        finish({ committed, staleDenied, confirmations, revision: storage.state(run.id).revision,
          rendererPid: window.webContents.getOSProcessId(), visible: window.isVisible(),
          sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation,
          nodeIntegration: prefs.nodeIntegration, webSecurity: prefs.webSecurity });
      }).catch(error => finish({ error: String(error) }));
    `
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
      outfile: join(root, 'main.cjs'),
      logLevel: 'silent'
    })
    const require = createRequire(import.meta.url)
    const result = await runProcess({
      program: require('electron') as string,
      args: [join(root, 'main.cjs')],
      cwd: root,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, ORCA_BACKGROUND_LAUNCH: '1' },
      timeoutMs: 30_000,
      maxOutputBytes: 32_768
    })
    expect(result.timedOut, result.stderr).toBe(false)
    expect(result.code, result.stderr).toBe(0)
    const evidence = JSON.parse(readFileSync(output, 'utf8'))
    expect(evidence).toMatchObject({
      committed: {
        status: 'committed',
        view: { status: 'user_declared', trustedExecution: 'unavailable' }
      },
      staleDenied: true,
      revision: 1,
      confirmations: 0,
      visible: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    })
    expect(evidence.rendererPid).toBeGreaterThan(0)
    const restart = await runProcess({
      program: require('electron') as string,
      args: [join(root, 'main.cjs')],
      cwd: root,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: undefined,
        ORCA_BACKGROUND_LAUNCH: '1',
        ASSIGNMENT_FIXTURE_PHASE: 'restart'
      },
      timeoutMs: 30_000,
      maxOutputBytes: 32_768
    })
    expect(restart.timedOut, restart.stderr).toBe(false)
    expect(restart.code, restart.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(root, 'restart.json'), 'utf8'))).toMatchObject({
      selection: { view: { projectId: 'project', status: 'needs_reconfirmation' } },
      revoked: { status: 'committed', view: { projectId: null, status: 'revoked' } },
      confirmations: 1,
      revision: 2
    })
    expect(dirname(root)).toBe(artifactRoot)
    rmSync(root, { recursive: true, force: true })
  },
  75_000
)
