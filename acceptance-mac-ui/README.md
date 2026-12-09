# Disposable macOS native-dialog acceptance helper

Build only on an explicitly enabled GitHub macOS runner:

```sh
ORCA_DISPOSABLE_NATIVE_UI=1 node acceptance-mac-ui/build.mjs
```

Import `createNativeDialogs(child, evidenceDirectory)` from `dialogs.mjs` as the UI harness factory. The child must be the actual `_electron.launch().process()` directly owned by the Node driver. Each CLI call checks PID, same UID, live status, parent PID, and the pinned process start seconds/microseconds. Input is restricted to that process; the helper never activates another app or calls product IPC.

Native message boxes require one native AXSheet/AXDialog with the exact expected message, and one exact enabled button. Generic `Select Folder` requests map to one native AX file picker. Cmd-Shift-G and Return are posted to the guarded PID, then the real native folder button is pressed. Directory paths must be absolute existing non-symlink directories. Ambiguity and missing accessibility deny the action.

Each invocation stores the complete AX diagnostic tree/result. Renderer screenshots remain the UI harness responsibility. No native screenshots or screen recording permission are required.

Native compile, NSOpenPanel behavior, and execution are NOT_RUN on the Windows authoring host. Changes are scratch acceptance code, not product code. No replacement Main producer, fake IPC reply, seeded store, DB edit, credential read, is used. Native focus changes are permitted only for the exact bound app/picker on the explicitly isolated Actions runner.

Primary API references: Apple AXUIElement.h documentation and apple/darwin-xnu `bsd/sys/proc_info.h`.

## Cross-PID AX boundary repair

The first actual arm64 installed run `48240917827` reached normal onboarding, then failed folder registration because the original tree walker aborted on any cross-PID AX element. Its preserved error is `AX element is owned by another process`. That evidence did not identify the foreign PID or executable, so it cannot establish delegated file-picker ownership.

The repaired walker records one read-only foreign boundary node with AX owner PID/status, role/title/description/value, process parent/UID/start identity and executable path when available, then skips that subtree. Same-PID native sheets remain discoverable. NativeDialog and Press explicitly reject foreign markers; all keyboard input remains pinned to the original installed app PID. No XPC delegation authority was added. If the native file picker is actually hosted by OpenAndSavePanelService, this attempt remains BLOCKED with actionable owner metadata until exact app-window ancestry and system service identity are independently verified.

Native recompilation and rerun remain NOT_RUN on the authoring host. Historical failed evidence was not changed.

## Native folder-shortcut delivery repair

Arm run `48241953462` compiled the helper and matched the own-PID native file picker. Its pre/post tree is unchanged: PID 2360, AXSheet index 13 description `open`, AXBrowser, `Where:` Downloads, only AXTextField index 102 subrole AXSearchField, Cancel/Open. There is no Go To Folder field in the retained post-key tree. The failure is absent shortcut delivery, not a demonstrated field-selector mismatch.

The helper now verifies the exact native picker belongs under an own-PID AXWindow, sets that app frontmost, raises that exact native window/sheet, and sets its focused window when supported. Each keyboard down/up independently verifies pinned process identity, focused application PID, and focused-window ancestry within that exact picker parent. It first uses PID-targeted Cmd-Shift-G. Only if no Go dialog appears after 1.5 seconds, it uses a guarded session keyboard event while the exact app/window focus proof is still live. No unrelated app is activated or controlled, and every native input path remains CI-gated. Pre/post focus and shortcut AX trees plus frontmost/focused-window PIDs are retained in the choose command stderr evidence. Existing Go-field selection is unchanged pending actual post-shortcut evidence.

This revision has JS syntax checks only on the Windows authoring host; new native compile and runtime acceptance are NOT_RUN. Previous failed artifacts are preserved unchanged.

## Focusless hosted-session diagnostics

Arm run `48243210662` retained `frontmostPid=-1` and `focusedWindowPid=-1` after the exact app/window focus attempt. The keyboard focus guard correctly rejected input. Its own-PID native picker is present, but its Downloads AXBrowser list is empty; there is no retained ancestor menu, action list, writable-selected property, or URL evidence proving a safe absolute-path traversal.

This revision keeps the keyboard guard. On focus failure only, it records action names, settable Selected/Rows/Value/URL/Focused metadata, selected state, URL strings, and bounded row/column counts for own-PID nodes. It verifies the same native picker, exact existing Where popup and unchanged value, then expands that popup only if AXPress or AXShowMenu is actually advertised. It retains the expanded application tree and exact popup subtree, and intentionally returns `BLOCKED_NATIVE_FOCUS_UNAVAILABLE` awaiting real ancestor URL/action evidence. No directory is guessed or selected, no keyboard is posted, no foreign node is acted on, and no product API is invoked.

This is a diagnostic acceptance-helper repair, not evidence of a product defect. Native compile/rerun is NOT_RUN on the authoring host; previous failed runs remain unchanged.

## Capability-driven native path traversal

Arm diagnostic run `48244413726` established a same-PID Where menu: Downloads → runner → Users → Macintosh HD → runner-host recent item. Its native menu items advertise AXPick/AXPress/AXCancel, and the menu advertises AXCancel. AXURL values are empty. This supports selecting the actual home ancestor through the native UI, rather than sending an unverified keyboard shortcut.

On focus failure the helper now restricts traversal to non-symlink directory descendants of `getpwuid(geteuid())->pw_dir`. It reads the filesystem root volume label and requires the native Where menu's complete reversed ancestry to match the same-uid home through that root volume. It picks that actual home ancestor via its advertised AXPick/AXPress. For each requested component it searches only the own-PID native browser for one exact labeled cell/row with an advertised AXOpen/AXPress/AXConfirm or a writable AXSelected property. It uses only that discovered capability, requires the actual Where location to change, then verifies the entire reversed native ancestor chain to the root volume before continuing. Any exposed URL must also agree. Only after the whole requested path is verified does it press the actual native Open button. No foreign input, keyboard fallback with unknown focus, direct Main callback or seeded product state is used.

Diagnostics are retained after home selection and every component. Unsupported cells, ambiguous labels, no location update, or contradictory ancestor/URL data stop BLOCKED before authorization. Native compile and execution of this traversal are NOT_RUN on the Windows authoring host; real browser cell capabilities will be established by the next isolated runner execution. The choose CLI has a bounded 90-second deadline so multi-component AX traversal can finish before any product grant exists.

## Observed native filename control

Arm run `48246313348` passed the home ancestor pick and full Where-chain verification. Its next component `work` is own-PID node 166, role AXTextField, empty subrole/title/description, exact value `work`, under AXGroup 164 inside the native AXBrowser list. It exposes a file-reference AXURL and actions AXOpen/AXShowMenu/AXConfirm. The previous matcher accepted only AXCell/AXRow and therefore excluded this genuine native filename control.

The matcher now additionally accepts only an own-PID AXBrowser descendant with that observed role shape, exact component value, a file AXURL, and an advertised AXOpen action. It opens the filename using AXOpen and retains the existing full native ancestor-chain verification afterward. AXValue is never changed, because that control's writable value would rename the entry. Search fields and unsupported text fields remain excluded. Native compile and runtime of this narrow selector repair are NOT_RUN on the Windows authoring host; all prior run evidence remains unchanged.

## Native list selection after filename action rejection

Actual Intel run `48290044807` and arm64 run `48289853789` rejected filename AXOpen with `-25205` (`kAXErrorAttributeUnsupported`). The current helper replaces that filename action with selection on the exact owning AXList/AXTable/AXOutline. It requires a writable AXSelectedChildren attribute, or AXSelectedRows for an actual row, verifies that the chosen element is still a direct child of that own-PID container, and rechecks filename value/URL before selection. An exact singleton selection readback is required, followed by the existing actual Where location update and complete ancestor-chain verification. Item actions are no longer required; the container's writable selection is the capability gate. Unsupported selection stays BLOCKED without another filename action, rename, keyboard or product-state fallback.

The native tree records selected-children capability/count, and selection attempts retain capability and result codes. This change affects only acceptance tooling; product SHA and installer bytes are unchanged. Native compilation and selection/navigation remain unverified until the next isolated runner receipt.

Arm64 run `48429563342` compiled the helper, verified selection and Where ancestry through every requested component, then clicked the actual Open button. Node's default captured-output limit subsequently terminated the helper with ENOBUFS after 1,048,721 stderr characters, so folder registration and later UI stages remain unaccepted for that run. The wrapper now streams full native diagnostics into exclusive numbered `.stderr.log` files, retaining only a bounded 16 KiB tail plus path/byte-count metadata in JSON and errors. Existing command deadlines and target identity checks are unchanged. Real Node child regressions cover 2 MiB output, intact JSON stdout, failed exit/overwrite preservation, and timeout diagnostics. Installed acceptance still requires a fresh receipt for this transport repair.
