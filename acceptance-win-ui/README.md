# Disposable Windows runner dialog driver

Acceptance-only native Win32 helper. It never imports or patches the product's
Main, preload, IPC, dialog functions, settings, or stores. Do not run it on the
Owner's desktop. `build.mjs` and `dialogs.mjs` require `GITHUB_ACTIONS=true` and
`ORCA_DISPOSABLE_NATIVE_UI=1`; operations additionally require `RUNNER_OS=Windows`.

Build ahead of time on the disposable runner after dependencies are installed:

```
node <helper-directory>/build.mjs <product-checkout>
```

This uses the product checkout's existing node-gyp toolchain, targets the
acceptance driver's Node version, and adds no dependency. Keep the helper path
short on the runner to avoid Windows compiler intermediate-path limits. Source
and compiler logs should accompany acceptance artifacts.

The same Node driver that launches the installed app must import the wrapper:

```js
import { spawn } from 'node:child_process'
import { createNativeDialogs } from './dialogs.mjs'
const child = spawn(installedExe, normalArgs, { windowsHide: true, env })
const dialogs = createNativeDialogs(child, evidenceDirectory)
await dialogs.waitForDialog(child.pid, 'Authorize local Project scope')
dialogs.confirm(child.pid, 'Authorize local Project scope', 'Authorize once')
```

For Playwright Electron on Windows, the pinned SDK's
`playwright-core/lib/server/electron/electron.js` sets `shell=true` and quotes the
Electron command. Its `app.process()` is consequently the owned cmd.exe wrapper,
not the actual Electron Main. Obtain `mainPid` with read-only
`app.evaluate(() => process.pid)` and pass
`createNativeDialogs(app.process(), evidenceDirectory, { mainPid, executablePath })`.
The native binding verifies only the exact allowed chain: driver Node → retained
direct child System32/cmd.exe → retained direct child installed executable, or
driver Node → installed executable when root and Main PIDs are equal. Both live
process handles and exact creation times are retained; same-session ownership,
actual installed image, wrapper image and Main creation after wrapper are checked.
All controls require both retained processes still alive. Identity reports the
actual Main PID and wrapper PID/start/image separately. No broad ancestry or
process-name-only lookup is accepted.

`readExit(actualMainPid)` is read-only and intentionally does not require a live
wrapper or Main. It reads the retained Main handle's exact creation time, wait
state and exit code, so a cmd.exe exit alone cannot be reported as Electron exit.
It records an exit receipt. All other methods continue refusing dead processes.

`list(pid)` returns only the bound process's HWND tree, classes, control IDs,
text, rectangles, visibility, and enabled state. Native binding requires the exact
owned launch chain described above in the driver's Windows session; both retained
process handles and creation times are checked before every action. PID reuse,
child exit, unrelated windows, ambiguous dialog matches, or missing exact buttons
are refusal conditions. Passing a PID found by process-name search is unsupported.

`confirm(pid, expectedDialogText, buttonText)` sends BM_CLICK to the real matching
#32770 dialog's exact enabled native Button. Ampersand mnemonic markers are
ignored for matching. It captures the actual dialog tree and PrintWindow BMP
first. BMP or capture failure text remains in evidence; blank/occluded screenshots
must not be represented as a successful visual check.

`chooseDirectory(pid, path, expectedDialogText, buttonText)` uses the real native
folder dialog: foreground activation, Ctrl+L, Unicode keyboard input, Enter,
then the exact native selection button. Foreground is checked before each input
batch. This is permitted only on the disposable runner desktop. The driver must
verify the resulting normal UI shows the expected path and the product's root
identity checks accept it. A picker requiring a different shell layout or labels
must be diagnosed from the saved real HWND tree; never replace it with a Main
dialog return stub.

Feasibility limits: the runner must have an unlocked interactive desktop in the
same session, matching integrity level, and allow foreground input. A service,
locked desktop, UIPI restriction, custom non-Win32 dialog, Electron relaunch into
a different process, or unavailable control text is BLOCKED. Native Win32 HWND
trees do not expose Chromium's DOM; renderer control belongs to the separate CDP
driver. This helper alone proves no installation, model execution, or billing
outcome. All platform acceptance claims must use the final product SHA and the
actual installer and ordinary product UI.

Diagnostic-only exports now record the process window station, driver thread
desktop and read-only input desktop names/flags, target/driver/active-console
sessions, exact target image, and every target thread's desktop and window
enumeration result. Global, driver-desktop, target-thread-desktop and target-thread
enumeration return values/errors are preserved. Foreign HWND text is never read;
only aggregate enumeration counts and exact target-owned HWND metadata are
returned. `ownedAllHandles` includes deduplicated owned roots and descendants
discovered by these read-only paths. Initial and every capture diagnostics are
saved to JSON, including timeouts. No desktop is switched and existing action
matching/ownership checks are unchanged. Successful enumerations can retain an
incidental Win32 last-error value; assess `returned` alongside `lastError`.

Owner accepted the Project grant popup's display/recognition without readable
body text in Issue #25 comment 7548854963. For the exact Project-scope expected
phrase, recognition now requires the bound Main's single matching visible #32770
dialog, title `DevCrew`, and exactly two unique visible enabled native buttons:
`Cancel` and `Authorize once`. The task confirmation similarly requires title
`Execute Codex task`, `Cancel` and `Confirm task`. Native matching, JavaScript
waiting, screenshots and affirmative confirmation share the same recognizer.
Every affirmative click still requires the exact requested real native button.
Recognition evidence records `ownerAcceptedScopeRecognition` explicitly; prior
body-recognition failure receipts remain unchanged. No UIAutomation dependency,
COM body read, or new product authority is introduced.

Failure cleanup may call `cancelOwnedDialogs(actualMainPid)` to post WM_CLOSE
only to visible exact-owned #32770 windows; it never selects an affirmative
button. After a measured graceful quit attempt of at least 45000ms has failed,
the harness may call `stopOwnedMain(actualMainPid, elapsedMs)`. This uses only the
previously retained Main process handle, verifies its creation time and image
again, and terminates/waits on that handle. It does not reopen a PID, terminate
the wrapper, or enumerate/stop child processes. The wrapper may already have
exited. The resulting receipt explicitly sets `forcedCleanup: true` and
`normalExitAcceptance: false`; forced cleanup is never normal-exit acceptance.
Both cleanup methods remain disposable-runner gated and write evidence receipts.
