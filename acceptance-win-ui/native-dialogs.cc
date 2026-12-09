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

struct Target {
  DWORD pid;
  HANDLE process;
  FILETIME created;
  ~Target() { CloseHandle(process); }
};
static napi_value Fail(napi_env env, const char* text) {
  napi_throw_error(env, nullptr, text); return nullptr;
}
static bool Current(Target* t) {
  FILETIME c{}, e{}, k{}, u{};
  return t && WaitForSingleObject(t->process, 0) == WAIT_TIMEOUT &&
    GetProcessTimes(t->process, &c, &e, &k, &u) && CompareFileTime(&c, &t->created) == 0;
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
static bool Args(napi_env env, napi_callback_info info, size_t size, napi_value* args, Target*& target) {
  size_t count = size; void* pointer = nullptr;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != size ||
      napi_get_value_external(env, args[0], &pointer) != napi_ok) return false;
  target = static_cast<Target*>(pointer); return Current(target);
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
static HWND Dialog(Target* target, const std::wstring& expected) {
  HWND match = nullptr;
  if (expected.empty()) return nullptr;
  for (HWND root : Top(target)) {
    if (!IsWindowVisible(root) || Class(root) != L"#32770") continue;
    std::wstring text = Text(root);
    for (HWND child : Children(target, root)) text += L"\n" + Text(child);
    if (text.find(expected) != std::wstring::npos) {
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
static bool Click(Target* target, HWND dialog, HWND button) {
  if (!Owned(target, dialog) || !Owned(target, button) || !IsChild(dialog, button)) return false;
  DWORD_PTR ignored = 0;
  return SendMessageTimeoutW(button, BM_CLICK, 0, 0, SMTO_ABORTIFHUNG, 2000, &ignored) != 0;
}
static napi_value Bind(napi_env env, napi_callback_info info) {
  size_t count = 1; napi_value args[1]; uint32_t pid = 0;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 1 ||
      napi_get_value_uint32(env, args[0], &pid) != napi_ok || !pid) return Fail(env, "INVALID_PID");
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot == INVALID_HANDLE_VALUE) return Fail(env, "PROCESS_SNAPSHOT_FAILED");
  PROCESSENTRY32W entry{}; entry.dwSize = sizeof(entry); bool parent = false;
  if (Process32FirstW(snapshot, &entry)) do {
    if (entry.th32ProcessID == pid) { parent = entry.th32ParentProcessID == GetCurrentProcessId(); break; }
  } while (Process32NextW(snapshot, &entry));
  CloseHandle(snapshot);
  DWORD session = 0, ownSession = 0;
  if (!parent || !ProcessIdToSessionId(pid, &session) ||
      !ProcessIdToSessionId(GetCurrentProcessId(), &ownSession) || session != ownSession)
    return Fail(env, "TARGET_NOT_DIRECT_CHILD_IN_SAME_SESSION");
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, pid);
  FILETIME c{}, e{}, k{}, u{};
  if (!process) return Fail(env, "TARGET_OPEN_FAILED");
  if (!GetProcessTimes(process, &c, &e, &k, &u)) { CloseHandle(process); return Fail(env, "TARGET_TIME_FAILED"); }
  auto* target = new Target{pid, process, c}; napi_value value;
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
  Number(env, value, "parentPid", GetCurrentProcessId());
  Number(env, value, "creationTimeMs", static_cast<double>(time.QuadPart / 10000ULL - 11644473600000ULL));
  return value;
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
    {"list", nullptr, List, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"confirm", nullptr, Confirm, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"chooseDirectory", nullptr, Choose, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"screenshot", nullptr, Screenshot, nullptr, nullptr, nullptr, napi_default, nullptr}
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties); return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
