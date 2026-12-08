#include <node_api.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <limits.h>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

struct Entry {
  std::string name;
  int fd;
  struct stat identity;
};
struct Custody {
  std::vector<Entry> entries;
  std::string path;
  bool closed = false;
  void Close() {
    if (closed) return;
    closed = true;
    for (auto& entry : entries) close(entry.fd);
  }
  ~Custody() { Close(); }
};
static napi_value Null(napi_env env) {
  napi_value value; napi_get_null(env, &value); return value;
}
static Custody* Argument(napi_env env, napi_callback_info info) {
  size_t count = 1; napi_value args[1]; void* value = nullptr;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 1 ||
      napi_get_value_external(env, args[0], &value) != napi_ok) return nullptr;
  return static_cast<Custody*>(value);
}
static bool Same(const struct stat& a, const struct stat& b) {
  return S_ISDIR(a.st_mode) && S_ISDIR(b.st_mode) && a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}
static int Open(int parent, const char* name) {
  return openat(parent, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
}
static napi_value Acquire(napi_env env, napi_callback_info info) {
  size_t count = 1, length = 0; napi_value args[1];
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 1 ||
      napi_get_value_string_utf8(env, args[0], nullptr, 0, &length) != napi_ok ||
      length < 2 || length >= PATH_MAX) return Null(env);
  std::string path(length + 1, '\0');
  if (napi_get_value_string_utf8(env, args[0], path.data(), path.size(), &length) != napi_ok ||
      path.find('\0') != length) return Null(env);
  path.resize(length);
  if (path[0] != '/' || path.back() == '/') return Null(env);
  auto custody = std::make_unique<Custody>();
  custody->path = path;
  int root = Open(AT_FDCWD, "/"); struct stat rootStat{};
  if (root < 0) return Null(env);
  if (fstat(root, &rootStat) != 0 || !S_ISDIR(rootStat.st_mode)) { close(root); return Null(env); }
  custody->entries.push_back({"/", root, rootStat});
  size_t begin = 1;
  while (begin < path.size()) {
    const auto end = path.find('/', begin);
    const auto name = path.substr(begin, end == std::string::npos ? end : end - begin);
    if (name.empty() || name == "." || name == "..") return Null(env);
    int fd = Open(custody->entries.back().fd, name.c_str()); struct stat identity{};
    if (fd < 0) return Null(env);
    if (fstat(fd, &identity) != 0 || !S_ISDIR(identity.st_mode)) { close(fd); return Null(env); }
    custody->entries.push_back({name, fd, identity});
    if (end == std::string::npos) break;
    begin = end + 1;
  }
  // F_GETPATH preserves the filesystem spelling, including case-sensitive APFS paths.
  char canonical[PATH_MAX]{};
  if (fcntl(custody->entries.back().fd, F_GETPATH, canonical) != 0 || path != canonical)
    return Null(env);
  napi_value value;
  if (napi_create_external(env, custody.get(), [](napi_env, void* data, void*) {
      delete static_cast<Custody*>(data);
    }, nullptr, &value) != napi_ok) return Null(env);
  custody.release(); return value;
}
static napi_value Inspect(napi_env env, napi_callback_info info) {
  auto* custody = Argument(env, info);
  if (!custody || custody->closed) return Null(env);
  int current = -1; std::ostringstream identity;
  for (const auto& entry : custody->entries) {
    int next = Open(current < 0 ? AT_FDCWD : current, entry.name.c_str());
    if (current >= 0) close(current);
    current = next;
    struct stat held{}, fresh{};
    if (current < 0 || fstat(entry.fd, &held) != 0 || fstat(current, &fresh) != 0 ||
        !Same(entry.identity, held) || !Same(entry.identity, fresh)) {
      if (current >= 0) close(current);
      custody->Close(); return Null(env);
    }
    identity << std::hex << entry.identity.st_dev << ':' << entry.identity.st_ino << '/';
  }
  if (current >= 0) close(current);
  const auto text = identity.str(); napi_value value;
  napi_create_string_utf8(env, text.c_str(), text.size(), &value); return value;
}
static napi_value Close(napi_env env, napi_callback_info info) {
  auto* custody = Argument(env, info); if (custody) custody->Close(); return Null(env);
}
static napi_value CanonicalPath(napi_env env, napi_callback_info info) {
  auto* custody = Argument(env, info);
  if (!custody || custody->closed) return Null(env);
  napi_value value;
  napi_create_string_utf8(env, custody->path.c_str(), custody->path.size(), &value); return value;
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
