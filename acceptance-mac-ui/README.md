# Disposable macOS native-dialog acceptance helper

Build only on an explicitly enabled GitHub macOS runner:

```sh
ORCA_DISPOSABLE_NATIVE_UI=1 node acceptance-mac-ui/build.mjs
```

Import `createNativeDialogs(child, evidenceDirectory)` from `dialogs.mjs` as the UI harness factory. The child must be the actual `_electron.launch().process()` directly owned by the Node driver. Each CLI call checks PID, same UID, live status, parent PID, and the pinned process start seconds/microseconds. Input is restricted to that process; the helper never activates another app or calls product IPC.

Native message boxes require one native AXSheet/AXDialog with the exact expected message, and one exact enabled button. Generic `Select Folder` requests map to one native AX file picker. Cmd-Shift-G and Return are posted to the guarded PID, then the real native folder button is pressed. Directory paths must be absolute existing non-symlink directories. Ambiguity and missing accessibility deny the action.

Each invocation stores the complete AX diagnostic tree/result. Renderer screenshots remain the UI harness responsibility. No native screenshots or screen recording permission are required.

Native compile, NSOpenPanel behavior, and execution are NOT_RUN on the Windows authoring host. Changes are scratch acceptance code, not product code. No replacement Main producer, fake IPC reply, seeded store, DB edit, credential read, or target activation is used.

Primary API references: Apple AXUIElement.h documentation and apple/darwin-xnu `bsd/sys/proc_info.h`.

## Cross-PID AX boundary repair

The first actual arm64 installed run `48240917827` reached normal onboarding, then failed folder registration because the original tree walker aborted on any cross-PID AX element. Its preserved error is `AX element is owned by another process`. That evidence did not identify the foreign PID or executable, so it cannot establish delegated file-picker ownership.

The repaired walker records one read-only foreign boundary node with AX owner PID/status, role/title/description/value, process parent/UID/start identity and executable path when available, then skips that subtree. Same-PID native sheets remain discoverable. NativeDialog and Press explicitly reject foreign markers; all keyboard input remains pinned to the original installed app PID. No XPC delegation authority was added. If the native file picker is actually hosted by OpenAndSavePanelService, this attempt remains BLOCKED with actionable owner metadata until exact app-window ancestry and system service identity are independently verified.

Native recompilation and rerun remain NOT_RUN on the authoring host. Historical failed evidence was not changed.
