#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <node_api.h>
#include <string>
#include <vector>
#include <memory>
#include <sstream>
#include <iomanip>
#include <cstring>

struct Entry {
  std::wstring path;
  HANDLE handle = INVALID_HANDLE_VALUE;
  FILE_ID_INFO id{};
};
struct Custody {
  std::vector<Entry> entries;
  bool closed = false;
  std::wstring canonicalPath;
  void Close() {
    if (closed) return;
    closed = true;
    for (auto& e : entries) if (e.handle != INVALID_HANDLE_VALUE) CloseHandle(e.handle);
  }
  ~Custody() { Close(); }
};

static bool ReadIdentity(HANDLE h, FILE_ID_INFO& id) {
  FILE_ATTRIBUTE_TAG_INFO attr{};
  return GetFileInformationByHandleEx(h, FileAttributeTagInfo, &attr, sizeof(attr)) &&
    (attr.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) &&
    !(attr.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) &&
    GetFileInformationByHandleEx(h, FileIdInfo, &id, sizeof(id));
}
static HANDLE Open(const std::wstring& path) {
  return CreateFileW(path.c_str(), FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES,
    FILE_SHARE_READ, nullptr, OPEN_EXISTING,
    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
}
static bool Same(const FILE_ID_INFO& a, const FILE_ID_INFO& b) {
  return a.VolumeSerialNumber == b.VolumeSerialNumber &&
    memcmp(a.FileId.Identifier, b.FileId.Identifier, sizeof(a.FileId.Identifier)) == 0;
}
static std::vector<std::wstring> Paths(const std::wstring& root) {
  if (root.size() < 3 || !((root[0] >= L'A' && root[0] <= L'Z') ||
      (root[0] >= L'a' && root[0] <= L'z')) || root[1] != L':' || root[2] != L'\\') return {};
  std::vector<std::wstring> paths{L"\\\\?\\" + root.substr(0, 3)};
  size_t begin = 3;
  while (begin < root.size()) {
    const auto end = root.find(L'\\', begin);
    const auto part = root.substr(begin, end == std::wstring::npos ? end : end - begin);
    if (part.empty() || part == L"." || part == L".." || part.back() == L'.' ||
        part.back() == L' ' || part.find_first_of(L"/:*?\"<>|") != std::wstring::npos) return {};
    paths.push_back(L"\\\\?\\" + root.substr(0, end));
    if (end == std::wstring::npos) break;
    begin = end + 1;
  }
  return paths;
}
static napi_value Null(napi_env env) {
  napi_value value; napi_get_null(env, &value); return value;
}
static Custody* Argument(napi_env env, napi_callback_info info) {
  size_t count = 1; napi_value args[1];
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 1) return nullptr;
  void* value = nullptr;
  return napi_get_value_external(env, args[0], &value) == napi_ok ? static_cast<Custody*>(value) : nullptr;
}
static napi_value Acquire(napi_env env, napi_callback_info info) {
  size_t count = 1, length = 0; napi_value args[1];
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 1 ||
      napi_get_value_string_utf16(env, args[0], nullptr, 0, &length) != napi_ok || length > 32700) return Null(env);
  std::u16string input(length + 1, 0);
  if (napi_get_value_string_utf16(env, args[0], input.data(), input.size(), &length) != napi_ok) return Null(env);
  if (input.find(u'\0') != length) return Null(env);
  std::wstring root(reinterpret_cast<const wchar_t*>(input.data()), length);
  auto paths = Paths(root);
  if (paths.empty()) return Null(env);
  auto custody = std::make_unique<Custody>();
  for (const auto& path : paths) {
    Entry entry; entry.path = path; entry.handle = Open(path);
    if (entry.handle == INVALID_HANDLE_VALUE) return Null(env);
    if (!ReadIdentity(entry.handle, entry.id)) { CloseHandle(entry.handle); return Null(env); }
    custody->entries.push_back(entry);
  }
  wchar_t filesystem[64]{};
  if (!GetVolumeInformationByHandleW(custody->entries.back().handle, nullptr, 0, nullptr,
      nullptr, nullptr, filesystem, 64) || wcscmp(filesystem, L"NTFS") != 0) return Null(env);
  std::wstring finalPath(32768, 0);
  DWORD finalLength = GetFinalPathNameByHandleW(custody->entries.back().handle,
    finalPath.data(), static_cast<DWORD>(finalPath.size()), FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  if (!finalLength || finalLength >= finalPath.size()) return Null(env);
  finalPath.resize(finalLength);
  if (finalPath.substr(0, 4) != L"\\\\?\\") return Null(env);
  custody->canonicalPath = finalPath.substr(4);
  napi_value value;
  if (napi_create_external(env, custody.get(), [](napi_env, void* data, void*) {
      delete static_cast<Custody*>(data);
    }, nullptr, &value) != napi_ok) return Null(env);
  custody.release(); return value;
}
static napi_value Inspect(napi_env env, napi_callback_info info) {
  auto* custody = Argument(env, info);
  if (!custody || custody->closed) return Null(env);
  std::ostringstream identity;
  for (const auto& entry : custody->entries) {
    FILE_ID_INFO held{}, current{};
    HANDLE h = Open(entry.path);
    bool valid = h != INVALID_HANDLE_VALUE && ReadIdentity(entry.handle, held) &&
      ReadIdentity(h, current) && Same(entry.id, held) && Same(entry.id, current);
    if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
    if (!valid) { custody->Close(); return Null(env); }
    identity << std::hex << entry.id.VolumeSerialNumber << ':';
    for (const auto byte : entry.id.FileId.Identifier)
      identity << std::setw(2) << std::setfill('0') << static_cast<unsigned>(byte);
    identity << '/';
  }
  auto text = identity.str(); napi_value value;
  napi_create_string_utf8(env, text.c_str(), text.size(), &value); return value;
}
static napi_value Close(napi_env env, napi_callback_info info) {
  auto* custody = Argument(env, info); if (custody) custody->Close(); return Null(env);
}
static napi_value CanonicalPath(napi_env env, napi_callback_info info) {
  auto* custody = Argument(env, info);
  if (!custody || custody->closed) return Null(env);
  napi_value value;
  napi_create_string_utf16(env, reinterpret_cast<const char16_t*>(custody->canonicalPath.data()),
    custody->canonicalPath.size(), &value);
  return value;
}
static napi_value Init(napi_env env, napi_value exports) {
  const napi_property_descriptor properties[] = {
    {"acquire", nullptr, Acquire, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"inspect", nullptr, Inspect, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"close", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"canonicalPath", nullptr, CanonicalPath, nullptr, nullptr, nullptr, napi_default, nullptr}
  };
  napi_define_properties(env, exports, 4, properties); return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
