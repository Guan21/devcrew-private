#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <tlhelp32.h>
#include <node_api.h>
#include <string>
#include <vector>
#include <cstdint>
#include <cstring>
#include <algorithm>

struct Target {
  DWORD pid;
  HANDLE process;
  FILETIME created;
  DWORD rootPid;
  HANDLE rootProcess;
  FILETIME rootCreated;
  std::wstring image;
  std::wstring rootImage;
  ~Target() { CloseHandle(process); CloseHandle(rootProcess); }
};
static napi_value Fail(napi_env env, const char* text) {
  napi_throw_error(env, nullptr, text); return nullptr;
}
static bool LiveHandle(HANDLE process, const FILETIME& created) {
  FILETIME c{}, e{}, k{}, u{};
  return process && WaitForSingleObject(process, 0) == WAIT_TIMEOUT &&
    GetProcessTimes(process, &c, &e, &k, &u) && CompareFileTime(&c, &created) == 0;
}
static bool Current(Target* t) {
  return t && LiveHandle(t->process, t->created) && LiveHandle(t->rootProcess, t->rootCreated);
}
static bool Owned(Target* t, HWND window) {
  DWORD pid = 0; GetWindowThreadProcessId(window, &pid);
  return Current(t) && IsWindow(window) && pid == t->pid;
}
static std::wstring Text(HWND window) {
  wchar_t text[8192]{}; DWORD_PTR count = 0;
  SendMessageTimeoutW(window, WM_GETTEXT, 8191, reinterpret_cast<LPARAM>(text),
    SMTO_ABORTIFHUNG | SMTO_BLOCK, 250, &count);
  return text;
}
static std::wstring Class(HWND window) {
  wchar_t text[256]{}; GetClassNameW(window, text, 256); return text;
}
static std::wstring Normalize(std::wstring text) {
  std::wstring result;
  for (wchar_t c : text) if (c != L'&') result += c;
  return result;
}
static std::wstring String(napi_env env, napi_value value) {
  size_t length = 0;
  if (napi_get_value_string_utf16(env, value, nullptr, 0, &length) != napi_ok || length > 8192) return {};
  std::u16string text(length + 1, 0);
  if (napi_get_value_string_utf16(env, value, text.data(), text.size(), &length) != napi_ok ||
      text.find(u'\0') != length) return {};
  return std::wstring(reinterpret_cast<const wchar_t*>(text.data()), length);
}
static napi_value Wide(napi_env env, const std::wstring& text) {
  napi_value value;
  napi_create_string_utf16(env, reinterpret_cast<const char16_t*>(text.data()), text.size(), &value);
  return value;
}
static void Number(napi_env env, napi_value object, const char* key, double number) {
  napi_value value; napi_create_double(env, number, &value); napi_set_named_property(env, object, key, value);
}
static void Boolean(napi_env env, napi_value object, const char* key, bool boolean) {
  napi_value value; napi_get_boolean(env, boolean, &value); napi_set_named_property(env, object, key, value);
}
static void Property(napi_env env, napi_value object, const char* key, const std::wstring& text) {
  napi_set_named_property(env, object, key, Wide(env, text));
}
static napi_value UserObject(napi_env env, HANDLE handle) {
  napi_value value; napi_create_object(env, &value);
  Number(env, value, "handle", static_cast<double>(reinterpret_cast<uintptr_t>(handle)));
  if (!handle) { Boolean(env, value, "available", false); return value; }
  wchar_t name[1024]{}; DWORD needed = 0;
  SetLastError(ERROR_SUCCESS);
  BOOL named = GetUserObjectInformationW(handle, UOI_NAME, name, sizeof(name), &needed);
  DWORD nameError = GetLastError();
  Boolean(env, value, "available", named != FALSE);
  Number(env, value, "nameError", nameError);
  if (named) Property(env, value, "name", name);
  USEROBJECTFLAGS flags{};
  SetLastError(ERROR_SUCCESS);
  BOOL flagged = GetUserObjectInformationW(handle, UOI_FLAGS, &flags, sizeof(flags), &needed);
  Number(env, value, "flagsError", GetLastError());
  if (flagged) Number(env, value, "flags", flags.dwFlags);
  return value;
}
static napi_value WindowIdentity(napi_env env, Target* target, HWND window) {
  napi_value row; napi_create_object(env, &row);
  DWORD pid = 0; DWORD tid = GetWindowThreadProcessId(window, &pid);
  Number(env, row, "hwnd", static_cast<double>(reinterpret_cast<uintptr_t>(window)));
  Number(env, row, "pid", pid); Number(env, row, "threadId", tid);
  Boolean(env, row, "owned", Owned(target, window));
  if (Owned(target, window)) {
    Property(env, row, "class", Class(window)); Property(env, row, "text", Text(window));
    Boolean(env, row, "visible", IsWindowVisible(window) != FALSE);
    Boolean(env, row, "enabled", IsWindowEnabled(window) != FALSE);
    Number(env, row, "parent", static_cast<double>(reinterpret_cast<uintptr_t>(GetParent(window))));
    Number(env, row, "owner", static_cast<double>(reinterpret_cast<uintptr_t>(GetWindow(window, GW_OWNER))));
    Number(env, row, "root", static_cast<double>(reinterpret_cast<uintptr_t>(GetAncestor(window, GA_ROOT))));
    Number(env, row, "controlId", GetDlgCtrlID(window));
  }
  return row;
}
static bool RawArgs(napi_env env, napi_callback_info info, size_t size, napi_value* args, Target*& target) {
  size_t count = size; void* pointer = nullptr;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != size ||
      napi_get_value_external(env, args[0], &pointer) != napi_ok) return false;
  target = static_cast<Target*>(pointer); return target != nullptr;
}
static bool Args(napi_env env, napi_callback_info info, size_t size, napi_value* args, Target*& target) {
  return RawArgs(env, info, size, args, target) && Current(target);
}
struct Windows { Target* target; std::vector<HWND> windows; };
static BOOL CALLBACK Collect(HWND window, LPARAM context) {
  auto* data = reinterpret_cast<Windows*>(context);
  if (Owned(data->target, window)) data->windows.push_back(window);
  return TRUE;
}
static std::vector<HWND> Top(Target* target) {
  Windows data{target, {}}; EnumWindows(Collect, reinterpret_cast<LPARAM>(&data)); return data.windows;
}
static std::vector<HWND> Children(Target* target, HWND root) {
  Windows data{target, {}}; EnumChildWindows(root, Collect, reinterpret_cast<LPARAM>(&data)); return data.windows;
}
static HWND Button(Target* target, HWND dialog, const std::wstring& expected);
static std::wstring ConcreteSignature(Target* target, HWND root, const std::wstring& expected) {
  if (!Owned(target, root) || Class(root) != L"#32770" || !IsWindowVisible(root)) return {};
  const bool scope = expected == L"Authorize local Project scope for 60 seconds" || expected == L"Authorize local Project scope";
  const bool task = expected == L"Run this read-only task with your configured Codex provider?" || expected == L"Execute Codex task";
  if ((!scope && !task) || Text(root) != (scope ? L"DevCrew" : L"Execute Codex task")) return {};
  if (!Button(target, root, L"Cancel") || !Button(target, root, scope ? L"Authorize once" : L"Confirm task")) return {};
  unsigned buttons = 0;
  for (HWND child : Children(target, root))
    if (Class(child) == L"Button" && IsWindowVisible(child) && IsWindowEnabled(child)) ++buttons;
  if (buttons != 2) return {};
  return scope ? L"Owner accepted Project dialog display/recognition; exact DevCrew title, Cancel and Authorize once; body text not required (Issue #25 comment 7548854963)"
    : L"Exact Execute Codex task title, Cancel and Confirm task; body text not required";
}
static HWND Dialog(Target* target, const std::wstring& expected) {
  HWND match = nullptr;
  if (expected.empty()) return nullptr;
  for (HWND root : Top(target)) {
    if (!IsWindowVisible(root) || Class(root) != L"#32770") continue;
    const bool concrete = expected == L"Authorize local Project scope for 60 seconds" ||
      expected == L"Authorize local Project scope" || expected == L"Run this read-only task with your configured Codex provider?" ||
      expected == L"Execute Codex task";
    bool matched = !ConcreteSignature(target, root, expected).empty();
    if (!concrete) {
      std::wstring text = Text(root);
      for (HWND child : Children(target, root)) text += L"\n" + Text(child);
      matched = text.find(expected) != std::wstring::npos;
    }
    if (matched) {
      if (match) return nullptr;
      match = root;
    }
  }
  return match;
}
static HWND Button(Target* target, HWND dialog, const std::wstring& expected) {
  HWND match = nullptr;
  for (HWND child : Children(target, dialog)) {
    if (Class(child) == L"Button" && IsWindowVisible(child) && IsWindowEnabled(child) &&
        Normalize(Text(child)) == Normalize(expected)) {
      if (match) return nullptr;
      match = child;
    }
  }
  return match;
}
static napi_value Recognize(napi_env env, napi_callback_info info) {
  napi_value args[2]; Target* target = nullptr;
  if (!Args(env, info, 2, args, target)) return Fail(env, "TARGET_EXPIRED");
  const auto expected = String(env, args[1]);
  HWND dialog = Dialog(target, expected);
  napi_value result; napi_create_object(env, &result);
  Boolean(env, result, "matched", dialog != nullptr); Number(env, result, "pid", target->pid);
  Property(env, result, "expected", expected);
  if (dialog) {
    Number(env, result, "hwnd", static_cast<double>(reinterpret_cast<uintptr_t>(dialog)));
    Property(env, result, "title", Text(dialog));
    const auto signature = ConcreteSignature(target, dialog, expected);
    Property(env, result, "matchKind", signature.empty() ? L"native text" : L"exact title and two unique native buttons");
    if (!signature.empty()) Property(env, result, "ownerAcceptedScopeRecognition", signature);
  }
  return result;
}
static bool Click(Target* target, HWND dialog, HWND button) {
  if (!Owned(target, dialog) || !Owned(target, button) || !IsChild(dialog, button)) return false;
  DWORD_PTR ignored = 0;
  return SendMessageTimeoutW(button, BM_CLICK, 0, 0, SMTO_ABORTIFHUNG, 2000, &ignored) != 0;
}
static napi_value Bind(napi_env env, napi_callback_info info) {
  size_t count = 3; napi_value args[3]; uint32_t rootPid = 0, pid = 0;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 3 ||
      napi_get_value_uint32(env, args[0], &rootPid) != napi_ok || !rootPid ||
      napi_get_value_uint32(env, args[1], &pid) != napi_ok || !pid) return Fail(env, "INVALID_PID_CHAIN");
  const auto expectedImage = String(env, args[2]);
  if (expectedImage.size() < 3 || expectedImage[1] != L':') return Fail(env, "EXACT_INSTALLED_IMAGE_REQUIRED");
  HANDLE rootProcess = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, rootPid);
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE | PROCESS_TERMINATE, FALSE, pid);
  FILETIME c{}, rootCreated{}, e{}, k{}, u{};
  if (!rootProcess || !process || !GetProcessTimes(rootProcess, &rootCreated, &e, &k, &u) ||
      !GetProcessTimes(process, &c, &e, &k, &u)) {
    if (rootProcess) CloseHandle(rootProcess); if (process) CloseHandle(process);
    return Fail(env, "TARGET_CHAIN_HANDLES_UNAVAILABLE");
  }
  auto* target = new Target{pid, process, c, rootPid, rootProcess, rootCreated, {}, {}};
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot == INVALID_HANDLE_VALUE) { delete target; return Fail(env, "PROCESS_SNAPSHOT_FAILED"); }
  PROCESSENTRY32W entry{}; entry.dwSize = sizeof(entry); DWORD rootParent = 0, targetParent = 0;
  if (Process32FirstW(snapshot, &entry)) do {
    if (entry.th32ProcessID == rootPid) rootParent = entry.th32ParentProcessID;
    if (entry.th32ProcessID == pid) targetParent = entry.th32ParentProcessID;
  } while (Process32NextW(snapshot, &entry));
  CloseHandle(snapshot);
  DWORD session = 0, ownSession = 0, rootSession = 0;
  if (rootParent != GetCurrentProcessId() || targetParent != (rootPid == pid ? GetCurrentProcessId() : rootPid) ||
      !ProcessIdToSessionId(pid, &session) || !ProcessIdToSessionId(rootPid, &rootSession) ||
      !ProcessIdToSessionId(GetCurrentProcessId(), &ownSession) || session != ownSession || rootSession != ownSession ||
      CompareFileTime(&c, &rootCreated) < 0) {
    delete target; return Fail(env, "TARGET_NOT_EXACT_OWNED_LAUNCH_CHAIN");
  }
  const auto image = [](HANDLE handle) {
    wchar_t path[32768]{}; DWORD length = 32768;
    return QueryFullProcessImageNameW(handle, 0, path, &length) ? std::wstring(path, length) : std::wstring();
  };
  const auto sameImage = [](std::wstring left, std::wstring right) {
    for (auto* path : {&left, &right}) {
      if (path->rfind(L"\\\\?\\", 0) == 0) path->erase(0, 4);
      std::replace(path->begin(), path->end(), L'/', L'\\');
    }
    return CompareStringOrdinal(left.c_str(), -1, right.c_str(), -1, TRUE) == CSTR_EQUAL;
  };
  target->image = image(process); target->rootImage = image(rootProcess);
  wchar_t systemDirectory[MAX_PATH]{}; const UINT systemLength = GetSystemDirectoryW(systemDirectory, MAX_PATH);
  const std::wstring cmd = systemLength && systemLength < MAX_PATH
    ? std::wstring(systemDirectory) + L"\\cmd.exe" : std::wstring();
  if (target->image.empty() || !sameImage(target->image, expectedImage) ||
      (rootPid != pid && (cmd.empty() || !sameImage(target->rootImage, cmd)))) {
    delete target; return Fail(env, "LAUNCH_WRAPPER_OR_INSTALLED_IMAGE_MISMATCH");
  }
  napi_value value;
  if (!Current(target) || napi_create_external(env, target, [](napi_env, void* data, void*) {
      delete static_cast<Target*>(data);
    }, nullptr, &value) != napi_ok) { delete target; return Fail(env, "TARGET_BIND_FAILED"); }
  return value;
}
static napi_value List(napi_env env, napi_callback_info info) {
  napi_value args[1]; Target* target = nullptr;
  if (!Args(env, info, 1, args, target)) return Fail(env, "TARGET_EXPIRED");
  napi_value result; napi_create_array(env, &result); uint32_t index = 0;
  for (HWND root : Top(target)) {
    auto windows = Children(target, root); windows.insert(windows.begin(), root);
    for (HWND window : windows) {
      RECT rect{}; GetWindowRect(window, &rect); napi_value row; napi_create_object(env, &row);
      Number(env, row, "hwnd", static_cast<double>(reinterpret_cast<uintptr_t>(window)));
      Number(env, row, "root", static_cast<double>(reinterpret_cast<uintptr_t>(root)));
      Number(env, row, "parent", static_cast<double>(reinterpret_cast<uintptr_t>(GetParent(window))));
      Number(env, row, "controlId", GetDlgCtrlID(window));
      Number(env, row, "pid", target->pid);
      Number(env, row, "left", rect.left); Number(env, row, "top", rect.top);
      Number(env, row, "width", rect.right - rect.left); Number(env, row, "height", rect.bottom - rect.top);
      Boolean(env, row, "visible", IsWindowVisible(window) != FALSE);
      Boolean(env, row, "enabled", IsWindowEnabled(window) != FALSE);
      napi_set_named_property(env, row, "class", Wide(env, Class(window)));
      napi_set_named_property(env, row, "text", Wide(env, Text(window)));
      napi_set_element(env, result, index++, row);
    }
  }
  return result;
}
static napi_value Identity(napi_env env, napi_callback_info info) {
  napi_value args[1]; Target* target = nullptr;
  if (!Args(env, info, 1, args, target)) return Fail(env, "TARGET_EXPIRED");
  napi_value value; napi_create_object(env, &value);
  ULARGE_INTEGER time{}; time.LowPart = target->created.dwLowDateTime; time.HighPart = target->created.dwHighDateTime;
  Number(env, value, "pid", target->pid);
  Number(env, value, "parentPid", target->rootPid == target->pid ? GetCurrentProcessId() : target->rootPid);
  Number(env, value, "driverPid", GetCurrentProcessId()); Number(env, value, "rootPid", target->rootPid);
  Number(env, value, "creationTimeMs", static_cast<double>(time.QuadPart / 10000ULL - 11644473600000ULL));
  time.LowPart = target->rootCreated.dwLowDateTime; time.HighPart = target->rootCreated.dwHighDateTime;
  Number(env, value, "rootCreationTimeMs", static_cast<double>(time.QuadPart / 10000ULL - 11644473600000ULL));
  Property(env, value, "image", target->image); Property(env, value, "rootImage", target->rootImage);
  return value;
}
static napi_value ReadExit(napi_env env, napi_callback_info info) {
  napi_value args[1]; Target* target = nullptr;
  if (!RawArgs(env, info, 1, args, target)) return Fail(env, "TARGET_HANDLE_REQUIRED");
  napi_value result; napi_create_object(env, &result);
  FILETIME c{}, e{}, k{}, u{};
  const bool identityCurrent = GetProcessTimes(target->process, &c, &e, &k, &u) &&
    CompareFileTime(&c, &target->created) == 0;
  const DWORD wait = WaitForSingleObject(target->process, 0);
  DWORD code = 0; const BOOL exitAvailable = GetExitCodeProcess(target->process, &code);
  Number(env, result, "pid", target->pid); Number(env, result, "rootPid", target->rootPid);
  Boolean(env, result, "retainedIdentityMatches", identityCurrent);
  Number(env, result, "waitResult", wait);
  Boolean(env, result, "exited", identityCurrent && wait == WAIT_OBJECT_0);
  Boolean(env, result, "exitCodeAvailable", exitAvailable != FALSE);
  if (exitAvailable) Number(env, result, "exitCode", code);
  Boolean(env, result, "rootAlive", LiveHandle(target->rootProcess, target->rootCreated));
  return result;
}
static bool RetainedMain(Target* target) {
  if (!target || !LiveHandle(target->process, target->created)) return false;
  wchar_t image[32768]{}; DWORD length = 32768;
  return QueryFullProcessImageNameW(target->process, 0, image, &length) &&
    std::wstring(image, length) == target->image;
}
static napi_value StopOwnedMain(napi_env env, napi_callback_info info) {
  napi_value args[2]; Target* target = nullptr; uint32_t gracefulWaitMs = 0;
  if (!RawArgs(env, info, 2, args, target) ||
      napi_get_value_uint32(env, args[1], &gracefulWaitMs) != napi_ok || gracefulWaitMs < 45000)
    return Fail(env, "PROVEN_45_SECOND_GRACEFUL_TIMEOUT_REQUIRED");
  if (!RetainedMain(target)) return Fail(env, "RETAINED_MAIN_NOT_LIVE_OR_IMAGE_CHANGED");
  const BOOL stopped = TerminateProcess(target->process, 0xE000D001);
  const DWORD stopError = stopped ? ERROR_SUCCESS : GetLastError();
  const DWORD waited = stopped ? WaitForSingleObject(target->process, 10000) : WAIT_FAILED;
  DWORD code = 0; const BOOL coded = GetExitCodeProcess(target->process, &code);
  napi_value result; napi_create_object(env, &result);
  Number(env, result, "pid", target->pid); Number(env, result, "rootPid", target->rootPid);
  Number(env, result, "gracefulWaitMs", gracefulWaitMs);
  Boolean(env, result, "forcedCleanup", true); Boolean(env, result, "normalExitAcceptance", false);
  Boolean(env, result, "terminateReturned", stopped != FALSE); Number(env, result, "terminateError", stopError);
  Number(env, result, "waitResult", waited); Boolean(env, result, "observedExited", waited == WAIT_OBJECT_0);
  if (coded) Number(env, result, "exitCode", code);
  return result;
}
static napi_value CancelOwnedDialogs(napi_env env, napi_callback_info info) {
  napi_value args[1]; Target* target = nullptr;
  if (!RawArgs(env, info, 1, args, target) || !RetainedMain(target)) return Fail(env, "RETAINED_MAIN_UNAVAILABLE");
  napi_value result; napi_create_array(env, &result); uint32_t index = 0;
  // Failure cleanup sends close only; no confirmation or affirmative button is selected.
  for (HWND root : Top(target)) {
    if (!Owned(target, root) || Class(root) != L"#32770" || !IsWindowVisible(root)) continue;
    napi_value row = WindowIdentity(env, target, root);
    if (RetainedMain(target) && Owned(target, root)) {
      const BOOL posted = PostMessageW(root, WM_CLOSE, 0, 0);
      Boolean(env, row, "closePosted", posted != FALSE);
      Number(env, row, "postError", posted ? ERROR_SUCCESS : GetLastError());
    }
    napi_set_element(env, result, index++, row);
  }
  return result;
}
struct Enumeration {
  Target* target;
  std::vector<HWND> owned;
  unsigned total = 0;
};
static BOOL CALLBACK DiagnosticCollect(HWND window, LPARAM context) {
  auto* data = reinterpret_cast<Enumeration*>(context);
  ++data->total;
  if (Owned(data->target, window)) data->owned.push_back(window);
  return TRUE;
}
static napi_value EnumerationResult(napi_env env, Target* target, const Enumeration& data, BOOL returned, DWORD error) {
  napi_value result, windows; napi_create_object(env, &result); napi_create_array(env, &windows);
  Boolean(env, result, "returned", returned != FALSE); Number(env, result, "lastError", error);
  Number(env, result, "totalHandlesEnumerated", data.total);
  Number(env, result, "ownedHandleCount", static_cast<double>(data.owned.size()));
  uint32_t index = 0;
  for (HWND window : data.owned) napi_set_element(env, windows, index++, WindowIdentity(env, target, window));
  napi_set_named_property(env, result, "ownedHandles", windows); return result;
}
static napi_value Diagnostics(napi_env env, napi_callback_info info) {
  napi_value args[1]; Target* target = nullptr;
  if (!Args(env, info, 1, args, target)) return Fail(env, "TARGET_EXPIRED");
  napi_value result; napi_create_object(env, &result);
  Number(env, result, "targetPid", target->pid); Number(env, result, "driverPid", GetCurrentProcessId());
  std::vector<HWND> allOwned;
  const auto remember = [&](HWND root) {
    auto windows = Children(target, root); windows.insert(windows.begin(), root);
    for (HWND window : windows) {
      if (Owned(target, window) && std::find(allOwned.begin(), allOwned.end(), window) == allOwned.end())
        allOwned.push_back(window);
    }
  };
  Number(env, result, "driverThreadId", GetCurrentThreadId());
  DWORD ownSession = 0, targetSession = 0;
  Boolean(env, result, "driverSessionAvailable", ProcessIdToSessionId(GetCurrentProcessId(), &ownSession) != FALSE);
  Boolean(env, result, "targetSessionAvailable", ProcessIdToSessionId(target->pid, &targetSession) != FALSE);
  Number(env, result, "driverSession", ownSession); Number(env, result, "targetSession", targetSession);
  Number(env, result, "activeConsoleSession", WTSGetActiveConsoleSessionId());
  napi_set_named_property(env, result, "processWindowStation", UserObject(env, GetProcessWindowStation()));
  HDESK desktop = GetThreadDesktop(GetCurrentThreadId());
  napi_set_named_property(env, result, "driverThreadDesktop", UserObject(env, desktop));
  SetLastError(ERROR_SUCCESS);
  HDESK inputDesktop = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
  Number(env, result, "openInputDesktopError", GetLastError());
  napi_set_named_property(env, result, "inputDesktop", UserObject(env, inputDesktop));
  if (inputDesktop) CloseDesktop(inputDesktop);
  wchar_t image[32768]{}; DWORD imageLength = 32768;
  SetLastError(ERROR_SUCCESS);
  BOOL imaged = QueryFullProcessImageNameW(target->process, 0, image, &imageLength);
  Number(env, result, "targetImageError", GetLastError());
  if (imaged) Property(env, result, "targetImage", std::wstring(image, imageLength));
  Enumeration global{target, {}, 0}; SetLastError(ERROR_SUCCESS);
  BOOL enumerated = EnumWindows(DiagnosticCollect, reinterpret_cast<LPARAM>(&global));
  DWORD enumerationError = GetLastError();
  napi_set_named_property(env, result, "enumWindows", EnumerationResult(env, target, global, enumerated, enumerationError));
  for (HWND window : global.owned) remember(window);
  Enumeration local{target, {}, 0}; SetLastError(ERROR_SUCCESS);
  BOOL desktopEnumerated = desktop ? EnumDesktopWindows(desktop, DiagnosticCollect, reinterpret_cast<LPARAM>(&local)) : FALSE;
  DWORD desktopError = GetLastError();
  napi_set_named_property(env, result, "enumDriverDesktopWindows", EnumerationResult(env, target, local, desktopEnumerated, desktopError));
  for (HWND window : local.owned) remember(window);
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
  Number(env, result, "threadSnapshotError", snapshot == INVALID_HANDLE_VALUE ? GetLastError() : ERROR_SUCCESS);
  napi_value threads; napi_create_array(env, &threads); uint32_t index = 0;
  if (snapshot != INVALID_HANDLE_VALUE) {
    THREADENTRY32 thread{}; thread.dwSize = sizeof(thread);
    if (Thread32First(snapshot, &thread)) do {
      if (thread.th32OwnerProcessID != target->pid || !Current(target)) continue;
      napi_value row; napi_create_object(env, &row); Number(env, row, "threadId", thread.th32ThreadID);
      SetLastError(ERROR_SUCCESS); HDESK assigned = GetThreadDesktop(thread.th32ThreadID);
      Number(env, row, "desktopLookupError", GetLastError());
      napi_set_named_property(env, row, "desktop", UserObject(env, assigned));
      Enumeration assignedWindows{target, {}, 0}; SetLastError(ERROR_SUCCESS);
      BOOL assignedReturned = assigned ? EnumDesktopWindows(assigned, DiagnosticCollect,
        reinterpret_cast<LPARAM>(&assignedWindows)) : FALSE;
      DWORD assignedError = GetLastError();
      napi_set_named_property(env, row, "enumAssignedDesktopWindows",
        EnumerationResult(env, target, assignedWindows, assignedReturned, assignedError));
      for (HWND window : assignedWindows.owned) remember(window);
      Enumeration owned{target, {}, 0}; SetLastError(ERROR_SUCCESS);
      BOOL found = EnumThreadWindows(thread.th32ThreadID, DiagnosticCollect, reinterpret_cast<LPARAM>(&owned));
      DWORD threadError = GetLastError();
      napi_set_named_property(env, row, "enumThreadWindows", EnumerationResult(env, target, owned, found, threadError));
      for (HWND window : owned.owned) remember(window);
      napi_set_element(env, threads, index++, row);
    } while (Thread32Next(snapshot, &thread));
    CloseHandle(snapshot);
  }
  napi_set_named_property(env, result, "targetThreads", threads);
  napi_value handles; napi_create_array(env, &handles); uint32_t handleIndex = 0;
  for (HWND window : allOwned) napi_set_element(env, handles, handleIndex++, WindowIdentity(env, target, window));
  napi_set_named_property(env, result, "ownedAllHandles", handles);
  Boolean(env, result, "targetStillCurrent", Current(target));
  return result;
}
static napi_value Confirm(napi_env env, napi_callback_info info) {
  napi_value args[3]; Target* target = nullptr;
  if (!Args(env, info, 3, args, target)) return Fail(env, "TARGET_EXPIRED");
  HWND dialog = Dialog(target, String(env, args[1]));
  HWND button = dialog ? Button(target, dialog, String(env, args[2])) : nullptr;
  if (!button || !Click(target, dialog, button)) return Fail(env, "EXACT_DIALOG_BUTTON_UNAVAILABLE");
  napi_value result; napi_get_boolean(env, true, &result); return result;
}
static bool Foreground(Target* target, HWND dialog) {
  return Owned(target, dialog) && GetAncestor(GetForegroundWindow(), GA_ROOT) == dialog;
}
static bool Keys(Target* target, HWND dialog, std::vector<INPUT>& input) {
  return Foreground(target, dialog) && SendInput(static_cast<UINT>(input.size()), input.data(), sizeof(INPUT)) == input.size();
}
static INPUT Key(WORD code, DWORD flags = 0) {
  INPUT input{}; input.type = INPUT_KEYBOARD; input.ki.wVk = code; input.ki.dwFlags = flags; return input;
}
static napi_value Choose(napi_env env, napi_callback_info info) {
  napi_value args[4]; Target* target = nullptr;
  if (!Args(env, info, 4, args, target)) return Fail(env, "TARGET_EXPIRED");
  const auto path = String(env, args[1]);
  if (path.size() < 3 || path.find_first_of(L"\r\n") != std::wstring::npos)
    return Fail(env, "INVALID_DIRECTORY_PATH");
  HWND dialog = Dialog(target, String(env, args[2]));
  if (!dialog || !Button(target, dialog, String(env, args[3]))) return Fail(env, "FOLDER_DIALOG_UNAVAILABLE");
  SetForegroundWindow(dialog); Sleep(100);
  std::vector<INPUT> shortcut{Key(VK_CONTROL), Key('L'), Key('L', KEYEVENTF_KEYUP), Key(VK_CONTROL, KEYEVENTF_KEYUP)};
  if (!Keys(target, dialog, shortcut)) return Fail(env, "FOLDER_FOREGROUND_UNAVAILABLE");
  Sleep(100);
  std::vector<INPUT> text;
  for (wchar_t c : path) {
    INPUT down{}; down.type = INPUT_KEYBOARD; down.ki.wScan = c; down.ki.dwFlags = KEYEVENTF_UNICODE;
    text.push_back(down); down.ki.dwFlags |= KEYEVENTF_KEYUP; text.push_back(down);
  }
  if (!Keys(target, dialog, text)) return Fail(env, "FOLDER_TEXT_INPUT_FAILED");
  std::vector<INPUT> enter{Key(VK_RETURN), Key(VK_RETURN, KEYEVENTF_KEYUP)};
  if (!Keys(target, dialog, enter)) return Fail(env, "FOLDER_NAVIGATION_FAILED");
  Sleep(400);
  HWND button = Button(target, dialog, String(env, args[3]));
  if (!Foreground(target, dialog) || !button || !Click(target, dialog, button))
    return Fail(env, "FOLDER_SELECTION_FAILED");
  napi_value result; napi_get_boolean(env, true, &result); return result;
}
static napi_value Screenshot(napi_env env, napi_callback_info callbackInfo) {
  napi_value args[2]; Target* target = nullptr;
  if (!Args(env, callbackInfo, 2, args, target)) return Fail(env, "TARGET_EXPIRED");
  HWND dialog = Dialog(target, String(env, args[1])); RECT rect{};
  if (!dialog || !GetWindowRect(dialog, &rect)) return Fail(env, "DIALOG_UNAVAILABLE");
  LONG width = rect.right - rect.left, height = rect.bottom - rect.top;
  if (width < 1 || height < 1 || width > 8192 || height > 8192) return Fail(env, "INVALID_CAPTURE_SIZE");
  HDC screen = GetDC(nullptr), memory = CreateCompatibleDC(screen);
  BITMAPINFO info{}; info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  info.bmiHeader.biWidth = width; info.bmiHeader.biHeight = -height;
  info.bmiHeader.biPlanes = 1; info.bmiHeader.biBitCount = 32; info.bmiHeader.biCompression = BI_RGB;
  void* pixels = nullptr;
  HBITMAP bitmap = CreateDIBSection(screen, &info, DIB_RGB_COLORS, &pixels, nullptr, 0);
  if (!screen || !memory || !bitmap || !pixels) {
    if (bitmap) DeleteObject(bitmap); if (memory) DeleteDC(memory); if (screen) ReleaseDC(nullptr, screen);
    return Fail(env, "CAPTURE_ALLOCATION_FAILED");
  }
  HGDIOBJ old = SelectObject(memory, bitmap);
  BOOL captured = PrintWindow(dialog, memory, 2);
  const size_t size = static_cast<size_t>(width) * static_cast<size_t>(height) * 4;
  std::vector<unsigned char> bytes(sizeof(BITMAPFILEHEADER) + sizeof(BITMAPINFOHEADER) + size);
  BITMAPFILEHEADER file{}; file.bfType = 0x4d42; file.bfOffBits = sizeof(BITMAPFILEHEADER) + sizeof(BITMAPINFOHEADER);
  file.bfSize = static_cast<DWORD>(bytes.size());
  memcpy(bytes.data(), &file, sizeof(file)); memcpy(bytes.data() + sizeof(file), &info.bmiHeader, sizeof(info.bmiHeader));
  memcpy(bytes.data() + file.bfOffBits, pixels, size);
  SelectObject(memory, old); DeleteObject(bitmap); DeleteDC(memory); ReleaseDC(nullptr, screen);
  if (!captured || !Owned(target, dialog)) return Fail(env, "PRINTWINDOW_FAILED");
  napi_value buffer; void* copied = nullptr;
  napi_create_buffer_copy(env, bytes.size(), bytes.data(), &copied, &buffer); return buffer;
}
static napi_value Init(napi_env env, napi_value exports) {
  const napi_property_descriptor properties[] = {
    {"bind", nullptr, Bind, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"identity", nullptr, Identity, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"readExit", nullptr, ReadExit, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"stopOwnedMain", nullptr, StopOwnedMain, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"cancelOwnedDialogs", nullptr, CancelOwnedDialogs, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"diagnostics", nullptr, Diagnostics, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"list", nullptr, List, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"recognize", nullptr, Recognize, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"confirm", nullptr, Confirm, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"chooseDirectory", nullptr, Choose, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"screenshot", nullptr, Screenshot, nullptr, nullptr, nullptr, napi_default, nullptr}
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties); return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
