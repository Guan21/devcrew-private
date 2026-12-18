#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <algorithm>
#include <fstream>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

// Empirical probe only: no authority, installer, user data, or production host.
struct Handle {
  HANDLE value = INVALID_HANDLE_VALUE;
  explicit Handle(HANDLE h = INVALID_HANDLE_VALUE) : value(h) {}
  ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
};
struct OwnedProcess : PROCESS_INFORMATION {
  OwnedProcess() : PROCESS_INFORMATION{} {}
  OwnedProcess(const OwnedProcess&) = delete;
  OwnedProcess& operator=(const OwnedProcess&) = delete;
  OwnedProcess(OwnedProcess&& other) noexcept : PROCESS_INFORMATION(other) {
    other.hProcess = nullptr; other.hThread = nullptr;
  }
  ~OwnedProcess() {
    if (hProcess) {
      if (WaitForSingleObject(hProcess, 0) == WAIT_TIMEOUT) {
        TerminateProcess(hProcess, 93);
        WaitForSingleObject(hProcess, 5000);
      }
      CloseHandle(hProcess);
    }
    if (hThread) CloseHandle(hThread);
  }
};
std::wstring exe;
void result(const std::wstring& name, BOOL ok, DWORD error = 0) {
  std::wcout << name << L" ok=" << !!ok << L" error=" << error << std::endl;
}
HANDLE directory(const std::wstring& path, DWORD access, DWORD share,
                 DWORD flags = FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT) {
  return CreateFileW(path.c_str(), access, share, nullptr, OPEN_EXISTING, flags, nullptr);
}
std::wstring identity(HANDLE h) {
  BY_HANDLE_FILE_INFORMATION info{};
  if (!GetFileInformationByHandle(h, &info)) return L"unavailable:" + std::to_wstring(GetLastError());
  return std::to_wstring(info.dwVolumeSerialNumber) + L":" +
         std::to_wstring(info.nFileIndexHigh) + L":" + std::to_wstring(info.nFileIndexLow);
}
void inspect(const std::wstring& label, HANDLE h) {
  wchar_t path[32768]{};
  DWORD n = GetFinalPathNameByHandleW(h, path, 32768, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  FILE_ATTRIBUTE_TAG_INFO tag{};
  BOOL tagged = GetFileInformationByHandleEx(h, FileAttributeTagInfo, &tag, sizeof(tag));
  std::wcout << label << L" id=" << identity(h) << L" final=" << (n ? path : L"unavailable")
             << L" tagQuery=" << tagged << L" attributes=" << tag.FileAttributes
             << L" reparseTag=" << tag.ReparseTag << std::endl;
}
void move(const std::wstring& label, const std::wstring& from, const std::wstring& to) {
  SetLastError(0);
  BOOL ok = MoveFileExW(from.c_str(), to.c_str(), 0);
  result(label, ok, ok ? 0 : GetLastError());
}
OwnedProcess spawn(const std::wstring& cwd, const std::wstring& args,
                          DWORD flags = CREATE_SUSPENDED | CREATE_NO_WINDOW) {
  STARTUPINFOW si{};
  si.cb = sizeof(si);
  OwnedProcess pi;
  std::wstring cmd = L"\"" + exe + L"\" " + args;
  SetLastError(0);
  BOOL ok = CreateProcessW(exe.c_str(), cmd.data(), nullptr, nullptr, FALSE,
                           flags, nullptr, cwd.c_str(), &si, &pi);
  result(L"CreateProcess flags=" + std::to_wstring(flags), ok, ok ? 0 : GetLastError());
  return pi;
}
void finish(OwnedProcess& pi, bool resume, DWORD timeout = 5000) {
  if (!pi.hProcess) return;
  if (resume) {
    DWORD prior = ResumeThread(pi.hThread);
    result(L"ResumeThread prior=" + std::to_wstring(prior), prior != DWORD(-1),
           prior == DWORD(-1) ? GetLastError() : 0);
  } else {
    BOOL ok = TerminateProcess(pi.hProcess, 91);
    result(L"owned-only TerminateProcess", ok, ok ? 0 : GetLastError());
  }
  DWORD wait = WaitForSingleObject(pi.hProcess, timeout);
  result(L"owned process signaled", wait == WAIT_OBJECT_0, wait);
  if (wait != WAIT_OBJECT_0) {
    TerminateProcess(pi.hProcess, 92);
    WaitForSingleObject(pi.hProcess, 5000);
  }
  DWORD code = 0;
  GetExitCodeProcess(pi.hProcess, &code);
  std::wcout << L"owned exit=" << code << std::endl;
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  pi.hProcess = nullptr; pi.hThread = nullptr;
}
void mkdir(const std::wstring& path) {
  if (!CreateDirectoryW(path.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS)
    throw GetLastError();
}
void childReport(const std::wstring& output) {
  wchar_t cwd[32768]{};
  GetCurrentDirectoryW(32768, cwd);
  Handle h(directory(L".", FILE_READ_ATTRIBUTES, 7));
  Handle file(CreateFileW(output.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr,
                          CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
  std::wstring text = L"child cwd=" + std::wstring(cwd) + L" id=" + identity(h.value) + L"\r\n";
  DWORD wrote = 0;
  if (file.value == INVALID_HANDLE_VALUE ||
      !WriteFile(file.value, text.data(), DWORD(text.size() * sizeof(wchar_t)), &wrote, nullptr))
    ExitProcess(95);
  std::wstring marker = output.substr(output.find_last_of(L"\\") + 1) + L".relative";
  Handle relative(CreateFileW(marker.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr,
                              CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
  if (relative.value == INVALID_HANDLE_VALUE) ExitProcess(94);
}
void pinCases(const std::wstring& root) {
  {
    std::wstring base = root + L"\\pre-acquire";
    mkdir(base); mkdir(base + L"\\leaf");
    Handle parent(directory(base, 129, 3));
    Handle selected(directory(base + L"\\leaf", 128, 7));
    inspect(L"selected before acquire barrier", selected.value);
    move(L"replace child while only ancestor strongly pinned", base + L"\\leaf", base + L"\\old");
    mkdir(base + L"\\leaf");
    Handle acquired(directory(base + L"\\leaf", 129, 3));
    inspect(L"acquired after replacement", acquired.value);
  }
  for (DWORD access : {DWORD(0), DWORD(FILE_READ_ATTRIBUTES), DWORD(FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES)}) {
    for (DWORD share : {DWORD(3), DWORD(7)}) {
      std::wstring stem = root + L"\\pin-" + std::to_wstring(access) + L"-" + std::to_wstring(share);
      mkdir(stem); mkdir(stem + L"\\ancestor"); mkdir(stem + L"\\ancestor\\leaf");
      std::wcout << L"CASE access=" << access << L" share=" << share << L" flags=35651584" << std::endl;
      Handle a(directory(stem + L"\\ancestor", access, share));
      Handle l(directory(stem + L"\\ancestor\\leaf", access, share));
      result(L"open ancestor", a.value != INVALID_HANDLE_VALUE, a.value == INVALID_HANDLE_VALUE ? GetLastError() : 0);
      result(L"open leaf", l.value != INVALID_HANDLE_VALUE, l.value == INVALID_HANDLE_VALUE ? GetLastError() : 0);
      inspect(L"retained leaf", l.value);
      move(L"leaf rename at confirm", stem + L"\\ancestor\\leaf", stem + L"\\ancestor\\leaf-old");
      move(L"ancestor rename pre-spawn", stem + L"\\ancestor", stem + L"\\ancestor-old");
    }
  }
  std::wstring base = root + L"\\leaf-only";
  mkdir(base); mkdir(base + L"\\ancestor"); mkdir(base + L"\\ancestor\\leaf");
  Handle leaf(directory(base + L"\\ancestor\\leaf", FILE_READ_ATTRIBUTES, 3));
  move(L"leaf-only pin ancestor rename", base + L"\\ancestor", base + L"\\renamed");
}
void cwdCase(const std::wstring& root, bool pinned, bool replaceBeforeCreate) {
  std::wstring label = std::wstring(pinned ? L"pinned" : L"shared-delete") + (replaceBeforeCreate ? L"-pre-spawn" : L"-pre-resume");
  std::wstring base = root + L"\\" + label;
  mkdir(base); mkdir(base + L"\\ancestor"); mkdir(base + L"\\ancestor\\leaf");
  DWORD access = pinned ? FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES : FILE_READ_ATTRIBUTES;
  Handle ancestor(directory(base + L"\\ancestor", access, pinned ? 3 : 7));
  Handle leaf(directory(base + L"\\ancestor\\leaf", access, pinned ? 3 : 7));
  std::wcout << L"CASE " << label << L" retained=" << identity(leaf.value) << std::endl;
  auto replace = [&]() {
    move(L"replace ancestor barrier", base + L"\\ancestor", base + L"\\ancestor-old");
    if (GetFileAttributesW((base + L"\\ancestor").c_str()) == INVALID_FILE_ATTRIBUTES) {
      mkdir(base + L"\\ancestor"); mkdir(base + L"\\ancestor\\leaf");
    }
    move(L"replace leaf barrier", base + L"\\ancestor\\leaf", base + L"\\ancestor\\leaf-old");
    if (GetFileAttributesW((base + L"\\ancestor\\leaf").c_str()) == INVALID_FILE_ATTRIBUTES)
      mkdir(base + L"\\ancestor\\leaf");
    Handle actual(directory(base + L"\\ancestor\\leaf", FILE_READ_ATTRIBUTES, 7));
    inspect(L"winning path now", actual.value);
  };
  if (replaceBeforeCreate) replace();
  auto pi = spawn(base + L"\\ancestor\\leaf", L"--child \"" + root + L"\\" + label + L".txt\"");
  if (!replaceBeforeCreate) replace();
  inspect(L"retained before resume", leaf.value);
  finish(pi, true);
}
void aliases(const std::wstring& root) {
  std::wstring target = root + L"\\alias-target";
  mkdir(target); mkdir(target + L"\\child");
  for (const auto& path : {target, target + L"\\child\\..", L"\\\\?\\" + target}) {
    Handle h(directory(path, FILE_READ_ATTRIBUTES, 7)); inspect(L"alias " + path, h.value);
  }
  std::wstring upper = target;
  std::transform(upper.begin(), upper.end(), upper.begin(), towupper);
  Handle c(directory(upper, FILE_READ_ATTRIBUTES, 7)); inspect(L"case alias", c.value);
  std::wstring sym = root + L"\\symbolic-link";
  BOOL ok = CreateSymbolicLinkW(sym.c_str(), target.c_str(), SYMBOLIC_LINK_FLAG_DIRECTORY | 2);
  result(L"ordinary user symlink creation", ok, ok ? 0 : GetLastError());
  for (const auto& link : {sym, root + L"\\junction"}) {
    Handle noFollow(directory(link, FILE_READ_ATTRIBUTES, 7));
    inspect(L"reparse no-follow " + link, noFollow.value);
    Handle follow(directory(link, FILE_READ_ATTRIBUTES, 7, FILE_FLAG_BACKUP_SEMANTICS));
    inspect(L"reparse follow " + link, follow.value);
    Handle descendant(directory(link + L"\\child", FILE_READ_ATTRIBUTES, 7));
    inspect(L"OPEN_REPARSE_POINT ancestor traversal " + link, descendant.value);
  }
}
void concurrent(const std::wstring& root) {
  for (DWORD access : {DWORD(FILE_READ_ATTRIBUTES), DWORD(FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY)}) {
  std::wstring base = root + L"\\concurrent-" + std::to_wstring(access);
  mkdir(base); mkdir(base + L"\\leaf");
  Handle h(directory(base + L"\\leaf", access, 3));
  unsigned moved = 0, denied = 0, other = 0;
  std::thread racer([&]() {
    for (int i = 0; i < 200; ++i) {
      if (MoveFileExW((base + L"\\leaf").c_str(), (base + L"\\old").c_str(), 0)) {
        ++moved; MoveFileExW((base + L"\\old").c_str(), (base + L"\\leaf").c_str(), 0);
      } else if (GetLastError() == ERROR_SHARING_VIOLATION) ++denied;
      else ++other;
    }
  });
  racer.join();
  std::wcout << L"concurrent access=" << access << L" share=3 rename attempts=200 moved=" << moved << L" sharingDenied=" << denied << L" other=" << other << std::endl;
  }
}
void jobs(const std::wstring& root) {
  auto canary = spawn(root, L"--wait");
  if (!canary.hProcess) throw DWORD(96);
  ResumeThread(canary.hThread);
  for (bool fail : {false, true}) {
    auto pi = spawn(root, L"--wait");
    if (!pi.hProcess) throw DWORD(97);
    Handle job(CreateJobObjectW(nullptr, nullptr));
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION info{};
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    BOOL policy = SetInformationJobObject(job.value, JobObjectExtendedLimitInformation, &info, sizeof(info));
    result(L"set Job kill-on-close test-only", policy, policy ? 0 : GetLastError());
    HANDLE restricted = nullptr;
    DuplicateHandle(GetCurrentProcess(), job.value, GetCurrentProcess(), &restricted, JOB_OBJECT_QUERY, FALSE, 0);
    Handle readOnlyJob(restricted);
    BOOL assigned = AssignProcessToJobObject(fail ? readOnlyJob.value : job.value, pi.hProcess);
    result(fail ? L"Job assignment missing assign right" : L"Job assignment before resume", assigned, assigned ? 0 : GetLastError());
    BOOL member = FALSE;
    IsProcessInJob(pi.hProcess, job.value, &member);
    result(L"exact process membership", member);
    // Refused controlled-launch path never resumes; target handle came from this spawn.
    finish(pi, false);
    result(L"unrelated canary live after cleanup", WaitForSingleObject(canary.hProcess, 0) == WAIT_TIMEOUT);
  }
  auto success = spawn(root, L"--child \"" + root + L"\\job-success.txt\"");
  Handle successJob(CreateJobObjectW(nullptr, nullptr));
  BOOL assigned = success.hProcess && AssignProcessToJobObject(successJob.value, success.hProcess);
  result(L"success path assign before resume", assigned, assigned ? 0 : GetLastError());
  finish(success, !!assigned);
  result(L"canary live after successful owned launch", WaitForSingleObject(canary.hProcess, 0) == WAIT_TIMEOUT);
  finish(canary, false);
}
void exceptionCleanup(const std::wstring& root) {
  auto canary = spawn(root, L"--wait");
  if (!canary.hProcess) throw DWORD(99);
  ResumeThread(canary.hThread);
  HANDLE observed = nullptr;
  try {
    auto target = spawn(root, L"--wait");
    if (!target.hProcess) throw DWORD(100);
    if (!DuplicateHandle(GetCurrentProcess(), target.hProcess, GetCurrentProcess(), &observed,
                         SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, 0)) throw GetLastError();
    throw DWORD(1234); // Force a pre-resume prerequisite failure after creation.
  } catch (DWORD error) {
    result(L"forced barrier failure observed", error == 1234, error);
  }
  Handle guard(observed);
  result(L"exception cleanup owned process signaled", observed && WaitForSingleObject(observed, 0) == WAIT_OBJECT_0);
  DWORD code = 0;
  if (observed) GetExitCodeProcess(observed, &code);
  std::wcout << L"exception cleanup exit=" << code << std::endl;
  result(L"canary live after exception cleanup", WaitForSingleObject(canary.hProcess, 0) == WAIT_TIMEOUT);
  finish(canary, false);
}
void breakaway(const std::wstring& root) {
  for (bool allow : {false, true}) {
    auto parent = spawn(root, L"--breakaway-parent \"" + root + L"\\breakaway-" + (allow ? L"allowed" : L"denied") + L".txt\"");
    Handle job(CreateJobObjectW(nullptr, nullptr));
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION info{};
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | (allow ? JOB_OBJECT_LIMIT_BREAKAWAY_OK : 0);
    BOOL ok = SetInformationJobObject(job.value, JobObjectExtendedLimitInformation, &info, sizeof(info));
    result(L"breakaway policy allow=" + std::to_wstring(allow), ok, ok ? 0 : GetLastError());
    ok = parent.hProcess && AssignProcessToJobObject(job.value, parent.hProcess);
    result(L"assign breakaway test parent", ok, ok ? 0 : GetLastError());
    finish(parent, true);
  }
}
void nodePty(const std::wstring& root, const std::wstring& node, const std::wstring& script) {
  for (int scenario : {0, 1, 2}) {
    bool pinned = scenario != 0;
    std::wstring label = scenario == 2 ? L"nodepty-fallback" : pinned ? L"nodepty-pinned" : L"nodepty-shared-delete";
    std::wstring base = root + L"\\" + label;
    mkdir(base); mkdir(base + L"\\leaf");
    Handle held(directory(base + L"\\leaf", pinned ? 129 : 128, pinned ? 3 : 7));
    std::wcout << L"CASE " << label << std::endl;
    inspect(L"nodepty retained before replacement", held.value);
    move(L"nodepty replace pre-spawn", base + L"\\leaf", base + L"\\old");
    if (GetFileAttributesW((base + L"\\leaf").c_str()) == INVALID_FILE_ATTRIBUTES) mkdir(base + L"\\leaf");
    std::wstring binary = exe;
    exe = node;
    std::wstring cwd = base + (scenario == 2 ? L"\\missing" : L"\\leaf");
    std::wstring args = L"\"" + script + L"\" \"" + binary + L"\" \"" + cwd + L"\" \"" + root + L"\\" + label + L".txt\"";
    if (scenario == 2) { mkdir(base + L"\\fallback"); args += L" \"" + base + L"\\fallback\""; }
    auto pi = spawn(root, args);
    exe = binary;
    finish(pi, true, 15000);
    inspect(L"nodepty retained after completion", held.value);
  }
}
int wmain(int argc, wchar_t** argv) {
  wchar_t module[32768]{}; GetModuleFileNameW(nullptr, module, 32768); exe = module;
  if (argc == 3 && std::wstring(argv[1]) == L"--child") { childReport(argv[2]); return 0; }
  if (argc == 2 && std::wstring(argv[1]) == L"--wait") { Sleep(30000); return 0; }
  if (argc == 3 && std::wstring(argv[1]) == L"--breakaway-parent") {
    wchar_t cwd[32768]{}; GetCurrentDirectoryW(32768, cwd);
    auto pi = spawn(cwd, L"--child \"" + std::wstring(argv[2]) + L"\"", CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB);
    DWORD error = pi.hProcess ? 0 : GetLastError();
    Handle log(CreateFileW((std::wstring(argv[2]) + L".status").c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr, CREATE_NEW, 0, nullptr));
    std::string status = "breakaway CreateProcess error=" + std::to_string(error);
    DWORD written = 0;
    WriteFile(log.value, status.data(), DWORD(status.size()), &written, nullptr);
    if (!pi.hProcess) return 98;
    BOOL member = FALSE; IsProcessInJob(pi.hProcess, nullptr, &member);
    result(L"breakaway child in any Job", member);
    finish(pi, true); return 0;
  }
  if (argc != 2 && argc != 4) return 2;
  std::wstring root = argv[1];
  if (root.rfind(L"E:\\AgentData\\Codex\\task-work\\phase2-native-20261126\\run-", 0) != 0) return 3;
  try {
    pinCases(root); aliases(root); concurrent(root);
    for (bool pinned : {true, false}) for (bool before : {true, false}) cwdCase(root, pinned, before);
    auto missing = spawn(root + L"\\missing-cwd", L"--child \"" + root + L"\\missing.txt\"");
    finish(missing, false);
    jobs(root); exceptionCleanup(root); breakaway(root);
    if (argc == 4) nodePty(root, argv[2], argv[3]);
  } catch (DWORD error) { result(L"FATAL prerequisite", FALSE, error); return 1; }
  return 0;
}
