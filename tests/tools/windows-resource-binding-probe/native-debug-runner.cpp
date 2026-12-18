#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <dbghelp.h>
#include <fstream>
#include <iostream>
#include <string>

// Never attaches: only observes the process returned by this test's CreateProcess.
struct Handle {
  HANDLE h = nullptr;
  explicit Handle(HANDLE value = nullptr) : h(value) {}
  ~Handle() { if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h); }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
};
struct Process {
  PROCESS_INFORMATION pi{};
  ~Process() {
    if (pi.hProcess) {
      if (WaitForSingleObject(pi.hProcess, 0) == WAIT_TIMEOUT) {
        TerminateProcess(pi.hProcess, 94);
        WaitForSingleObject(pi.hProcess, 5000);
      }
      CloseHandle(pi.hProcess);
    }
    if (pi.hThread) CloseHandle(pi.hThread);
  }
};
std::wstring quote(const std::wstring& value) {
  if (value.find(L'"') != std::wstring::npos) throw DWORD(87);
  return L"\"" + value + L"\"";
}
void stack(HANDLE process, DWORD threadId, const wchar_t* symbolPath) {
  Handle thread(OpenThread(THREAD_GET_CONTEXT | THREAD_QUERY_INFORMATION, FALSE, threadId));
  CONTEXT context{};
  context.ContextFlags = CONTEXT_FULL;
  if (!thread.h || !GetThreadContext(thread.h, &context)) {
    std::cout << "stack unavailable error=" << GetLastError() << std::endl; return;
  }
  SymSetOptions(SYMOPT_DEFERRED_LOADS | SYMOPT_LOAD_LINES | SYMOPT_UNDNAME | SYMOPT_FAIL_CRITICAL_ERRORS);
  BOOL symbols = SymInitializeW(process, symbolPath, TRUE);
  std::cout << "local symbols=" << symbols << std::endl;
  STACKFRAME64 frame{};
  frame.AddrPC = {context.Rip, 0, AddrModeFlat};
  frame.AddrFrame = {context.Rbp, 0, AddrModeFlat};
  frame.AddrStack = {context.Rsp, 0, AddrModeFlat};
  for (int i = 0; i < 40; ++i) {
    DWORD64 address = frame.AddrPC.Offset;
    IMAGEHLP_MODULE64 module{}; module.SizeOfStruct = sizeof(module);
    BOOL mapped = SymGetModuleInfo64(process, address, &module);
    char buffer[sizeof(SYMBOL_INFO) + MAX_SYM_NAME]{};
    auto symbol = reinterpret_cast<SYMBOL_INFO*>(buffer);
    symbol->SizeOfStruct = sizeof(SYMBOL_INFO); symbol->MaxNameLen = MAX_SYM_NAME;
    DWORD64 displacement = 0;
    BOOL named = SymFromAddr(process, address, &displacement, symbol);
    std::cout << "frame=" << i << " module=" << (mapped ? module.ModuleName : "unmapped")
      << " rva=0x" << std::hex << (mapped ? address - module.BaseOfImage : address)
      << " symbol=" << (named ? symbol->Name : "unavailable")
      << "+0x" << displacement << std::dec << std::endl;
    IMAGEHLP_LINE64 line{}; line.SizeOfStruct = sizeof(line);
    DWORD offset = 0;
    if (SymGetLineFromAddr64(process, address, &offset, &line))
      std::cout << "source=" << line.FileName << ":" << line.LineNumber << std::endl;
    if (!StackWalk64(IMAGE_FILE_MACHINE_AMD64, process, thread.h, &frame, &context,
        nullptr, SymFunctionTableAccess64, SymGetModuleBase64, nullptr) || !frame.AddrPC.Offset) break;
  }
  if (symbols) SymCleanup(process);
}
void module(HANDLE file) {
  wchar_t path[32768]{};
  if (file && GetFinalPathNameByHandleW(file, path, 32768, 0)) std::wcout << L"loaded=" << path << std::endl;
  if (file) CloseHandle(file);
}
int wmain(int argc, wchar_t** argv) {
  // node, driver, case, output-root, child-probe, package-root, local-symbol-path.
  if (argc != 8) return 2;
  std::wstring root = argv[4];
  const std::wstring prefix = L"E:\\AgentData\\Codex\\task-work\\phase2-fallback-diagnosis-20261126\\";
  if (root.rfind(prefix, 0) != 0 || GetFileAttributesW(root.c_str()) == INVALID_FILE_ATTRIBUTES) return 3;
  try {
    Handle job(CreateJobObjectW(nullptr, nullptr));
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!job.h || !SetInformationJobObject(job.h, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) throw GetLastError();
    STARTUPINFOW si{}; si.cb = sizeof(si);
    std::wstring canaryArgs = quote(argv[5]) + L" --wait";
    Process canary;
    if (!CreateProcessW(argv[5], canaryArgs.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW,
                        nullptr, root.c_str(), &si, &canary.pi)) throw GetLastError();
    Process target;
    bool debug = std::wstring(argv[3]).find(L"-plain") == std::wstring::npos;
    std::wstring args = quote(argv[1]) + L" " + quote(argv[2]) + L" " + quote(argv[3]) + L" " +
      quote(root) + L" " + quote(argv[5]) + L" " + quote(argv[6]);
    if (!CreateProcessW(argv[1], args.data(), nullptr, nullptr, FALSE,
          (debug ? DEBUG_ONLY_THIS_PROCESS : 0) | CREATE_SUSPENDED | CREATE_NO_WINDOW,
          nullptr, root.c_str(), &si, &target.pi)) throw GetLastError();
    if (!AssignProcessToJobObject(job.h, target.pi.hProcess)) throw GetLastError();
    if (ResumeThread(target.pi.hThread) == DWORD(-1)) throw GetLastError();
    ULONGLONG started = GetTickCount64();
    bool ended = false, timedOut = false;
    bool loaderBreakpoint = true;
    DWORD exitCode = STILL_ACTIVE;
    if (!debug) {
      ended = WaitForSingleObject(target.pi.hProcess, 30000) == WAIT_OBJECT_0;
      timedOut = !ended;
      GetExitCodeProcess(target.pi.hProcess, &exitCode);
    }
    while (debug && !ended) {
      DEBUG_EVENT event{};
      if (!WaitForDebugEvent(&event, 250)) {
        if (GetLastError() != ERROR_SEM_TIMEOUT) throw GetLastError();
        if (GetTickCount64() - started > 30000) {
          timedOut = true;
          TerminateProcess(target.pi.hProcess, 95);
        }
        if (GetTickCount64() - started > 35000) break;
        continue;
      }
      DWORD status = DBG_CONTINUE;
      switch (event.dwDebugEventCode) {
        case CREATE_PROCESS_DEBUG_EVENT:
          module(event.u.CreateProcessInfo.hFile);
          if (event.u.CreateProcessInfo.hProcess != target.pi.hProcess) CloseHandle(event.u.CreateProcessInfo.hProcess);
          if (event.u.CreateProcessInfo.hThread != target.pi.hThread) CloseHandle(event.u.CreateProcessInfo.hThread);
          break;
        case CREATE_THREAD_DEBUG_EVENT: CloseHandle(event.u.CreateThread.hThread); break;
        case LOAD_DLL_DEBUG_EVENT: module(event.u.LoadDll.hFile); break;
        case EXCEPTION_DEBUG_EVENT: {
          auto& ex = event.u.Exception;
          DWORD code = ex.ExceptionRecord.ExceptionCode;
          std::cout << "exception=0x" << std::hex << code << std::dec << " first=" << ex.dwFirstChance
                    << " thread=" << event.dwThreadId << std::endl;
          if (code == 0xC0000374 || code == 0xC0000005 || !ex.dwFirstChance)
            stack(target.pi.hProcess, event.dwThreadId, argv[7]);
          // Expected loader breakpoint is consumed; all application exceptions retain normal handling.
          if (code == EXCEPTION_BREAKPOINT && loaderBreakpoint) loaderBreakpoint = false;
          else status = DBG_EXCEPTION_NOT_HANDLED;
          break;
        }
        case EXIT_PROCESS_DEBUG_EVENT:
          exitCode = event.u.ExitProcess.dwExitCode; ended = true; break;
        default: break;
      }
      if (!ContinueDebugEvent(event.dwProcessId, event.dwThreadId, status)) throw GetLastError();
    }
    std::cout << "target exit=" << exitCode << " timedOut=" << timedOut << " debugExitObserved=" << ended << std::endl;
    if (!TerminateJobObject(job.h, 96)) throw GetLastError();
    if (WaitForSingleObject(target.pi.hProcess, 5000) != WAIT_OBJECT_0) throw DWORD(258);
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting{};
    bool empty = false;
    for (int i = 0; i < 100; ++i) {
      if (!QueryInformationJobObject(job.h, JobObjectBasicAccountingInformation, &accounting, sizeof(accounting), nullptr)) throw GetLastError();
      if (accounting.ActiveProcesses == 0) { empty = true; break; }
      Sleep(20);
    }
    bool live = WaitForSingleObject(canary.pi.hProcess, 0) == WAIT_TIMEOUT;
    std::cout << "owned Job empty=" << empty << " unrelated canary live=" << live << std::endl;
    return ended && !timedOut && empty && live && exitCode == 0 ? 0 : 1;
  } catch (DWORD error) { std::cout << "prerequisite error=" << error << std::endl; return 4; }
}
