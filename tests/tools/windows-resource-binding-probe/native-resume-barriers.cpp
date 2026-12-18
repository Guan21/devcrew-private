#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>

// Standalone host mechanism sample; no product authority or binding proof.
struct Handle {
  HANDLE value;
  explicit Handle(HANDLE h = nullptr) : value(h) {}
  ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
};
void require(bool ok, const char* operation) {
  if (!ok) throw std::runtime_error(std::string(operation) + " error=" + std::to_string(GetLastError()));
}
struct Process : PROCESS_INFORMATION {
  Process() : PROCESS_INFORMATION{} {}
  ~Process() {
    if (hProcess) {
      if (WaitForSingleObject(hProcess, 0) == WAIT_TIMEOUT) {
        TerminateProcess(hProcess, 97);
        WaitForSingleObject(hProcess, 5000);
      }
      CloseHandle(hProcess);
    }
    if (hThread) CloseHandle(hThread);
  }
};
void spawn(Process& process, const std::wstring& exe, const std::wstring& cwd,
           const std::wstring& args, bool suspended) {
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  std::wstring command = L"\"" + exe + L"\" " + args;
  require(CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, FALSE,
                        CREATE_NO_WINDOW | (suspended ? CREATE_SUSPENDED : 0),
                        nullptr, cwd.c_str(), &startup, &process) != 0, "CreateProcess");
}
struct Gate {
  std::mutex mutex;
  unsigned epoch = 1;
  bool eligible = true;
  bool resumed = false;
  bool revoke(unsigned callbackEpoch) {
    std::lock_guard<std::mutex> lock(mutex);
    if (callbackEpoch != epoch) return false;
    eligible = false;
    return true;
  }
  bool resume(unsigned launchEpoch, HANDLE thread) {
    std::lock_guard<std::mutex> lock(mutex);
    if (launchEpoch != epoch || !eligible) return false;
    const DWORD prior = ResumeThread(thread);
    require(prior == 1, "ResumeThread expected suspend count one");
    resumed = true;
    return true;
  }
};
void callbackBarrier(Gate& gate, unsigned callbackEpoch, bool expectedAccepted) {
  Handle reached(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  Handle completed(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  require(reached.value && completed.value, "barrier events");
  bool accepted = false;
  std::thread callback([&] {
    if (WaitForSingleObject(reached.value, 5000) == WAIT_OBJECT_0) accepted = gate.revoke(callbackEpoch);
    SetEvent(completed.value);
  });
  SetEvent(reached.value);
  const DWORD wait = WaitForSingleObject(completed.value, 6000);
  callback.join();
  require(wait == WAIT_OBJECT_0, "callback barrier bounded wait");
  require(accepted == expectedAccepted, "callback epoch isolation");
}
void scenario(const std::wstring& exe, const std::wstring& root, int stage, bool stale) {
  const std::wstring id = std::to_wstring(GetCurrentProcessId()) + L"-" + std::to_wstring(stage) + (stale ? L"-stale" : L"-current");
  const std::wstring startedName = L"Local\\DevCrewBarrierStarted-" + id;
  const std::wstring stopName = L"Local\\DevCrewBarrierStop-" + id;
  Handle started(CreateEventW(nullptr, TRUE, FALSE, startedName.c_str()));
  Handle stop(CreateEventW(nullptr, TRUE, FALSE, stopName.c_str()));
  require(started.value && stop.value, "child events");
  const std::wstring marker = root + L"\\" + id + L".marker";
  require(GetFileAttributesW(marker.c_str()) == INVALID_FILE_ATTRIBUTES, "fresh marker");
  Process child;
  Handle job(CreateJobObjectW(nullptr, nullptr));
  require(job.value != nullptr, "CreateJobObject");
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  require(SetInformationJobObject(job.value, JobObjectExtendedLimitInformation, &limits, sizeof(limits)) != 0, "job kill-on-close");
  Gate gate;
  if (stale) gate.epoch = 2;
  const unsigned launchEpoch = gate.epoch;
  spawn(child, exe, root, L"--child \"" + startedName + L"\" \"" + stopName + L"\" \"" + marker + L"\"", true);
  std::wcout << L"stage=" << stage << L" stale=" << stale << L" pid=" << child.dwProcessId << L" created-suspended=1" << std::endl;
  require(WaitForSingleObject(started.value, 0) == WAIT_TIMEOUT, "no entry before resume");
  if (stage == 0) callbackBarrier(gate, 1, !stale);
  require(AssignProcessToJobObject(job.value, child.hProcess) != 0, "AssignProcessToJobObject");
  BOOL member = FALSE;
  require(IsProcessInJob(child.hProcess, job.value, &member) && member, "exact job membership");
  if (stage == 1) callbackBarrier(gate, 1, !stale);
  require(WaitForSingleObject(started.value, 0) == WAIT_TIMEOUT, "no entry after assignment");
  if (stage == 2) callbackBarrier(gate, 1, !stale);
  const bool resumed = gate.resume(launchEpoch, child.hThread);
  require(resumed == (stale || stage == 3), "serialized final resume decision");
  if (resumed) {
    require(WaitForSingleObject(started.value, 5000) == WAIT_OBJECT_0, "child entry marker event");
    require(GetFileAttributesW(marker.c_str()) != INVALID_FILE_ATTRIBUTES, "child entry marker file");
  }
  if (stage == 3) callbackBarrier(gate, 1, !stale);
  if (!stale) require(!gate.eligible, "revoke removes eligibility");
  else require(gate.eligible, "stale callback preserves replacement epoch");
  if (resumed) {
    require(WaitForSingleObject(child.hProcess, 0) == WAIT_TIMEOUT, "post-resume revoke preserves running work");
    require(SetEvent(stop.value) != 0, "test-owned cooperative stop");
  } else {
    require(WaitForSingleObject(started.value, 0) == WAIT_TIMEOUT, "revoked child never entered");
    require(GetFileAttributesW(marker.c_str()) == INVALID_FILE_ATTRIBUTES, "revoked child no marker");
    require(TerminateProcess(child.hProcess, 91) != 0, "exact suspended child cleanup");
  }
  require(WaitForSingleObject(child.hProcess, 5000) == WAIT_OBJECT_0, "owned child cleanup exit");
  DWORD code = 0;
  require(GetExitCodeProcess(child.hProcess, &code) != 0 && code == (resumed ? 0UL : 91UL), "expected child exit");
  std::wcout << L"PASS stage=" << stage << L" stale=" << stale << L" resumed=" << resumed
             << L" eligibility=" << gate.eligible << L" exit=" << code << std::endl;
}
int wmain(int argc, wchar_t** argv) {
  try {
    if (argc == 5 && std::wstring(argv[1]) == L"--child") {
      Handle started(OpenEventW(EVENT_MODIFY_STATE, FALSE, argv[2]));
      Handle stop(OpenEventW(SYNCHRONIZE, FALSE, argv[3]));
      require(started.value && stop.value, "open child events");
      Handle marker(CreateFileW(argv[4], GENERIC_WRITE, FILE_SHARE_READ, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
      require(marker.value != INVALID_HANDLE_VALUE, "entry marker file");
      const char payload[] = "child entered\n";
      DWORD written = 0;
      require(WriteFile(marker.value, payload, sizeof(payload) - 1, &written, nullptr) && written == sizeof(payload) - 1, "write entry marker");
      SetEvent(started.value);
      return WaitForSingleObject(stop.value, 15000) == WAIT_OBJECT_0 ? 0 : 94;
    }
    if (argc == 2 && std::wstring(argv[1]) == L"--canary") { Sleep(30000); return 0; }
    require(argc == 2, "usage: native-resume-barriers evidence-directory");
    wchar_t buffer[32768]{};
    require(GetModuleFileNameW(nullptr, buffer, 32768) != 0, "own executable");
    const std::wstring exe(buffer), root(argv[1]);
    Process canary;
    spawn(canary, exe, root, L"--canary", false);
    std::wcout << L"owned unrelated canary pid=" << canary.dwProcessId << std::endl;
    for (int stage = 0; stage != 4; ++stage) {
      for (bool stale : {false, true}) {
        scenario(exe, root, stage, stale);
        require(WaitForSingleObject(canary.hProcess, 0) == WAIT_TIMEOUT, "unrelated canary survives scenario cleanup");
        std::wcout << L"canary-alive-after-cleanup=1" << std::endl;
      }
    }
    std::wcout << L"PASS fixed-eight-scenarios; standalone mechanism only" << std::endl;
    return 0;
  } catch (const std::exception& error) { std::cerr << "FAIL " << error.what() << std::endl; return 1; }
}
