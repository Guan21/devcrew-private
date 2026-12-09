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
