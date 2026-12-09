import Foundation
import ApplicationServices

let environment = ProcessInfo.processInfo.environment
guard environment["GITHUB_ACTIONS"] == "true",
      environment["RUNNER_ENVIRONMENT"] == "github-hosted",
      environment["RUNNER_OS"] == "macOS" else {
    fatalError("Disposable hosted macOS runner required")
}
// Read trust without prompting or changing the runner's privacy database.
let trusted = AXIsProcessTrusted()
let result: [String: Any] = [
    "productSha": environment["INPUT_PRODUCT_SHA"] ?? "",
    "harnessSha": environment["GITHUB_SHA"] ?? "",
    "runnerArchitecture": environment["RUNNER_ARCH"] ?? "",
    "accessibilityTrusted": trusted,
    "nativeDialogAutomation": trusted ? "NOT_RUN" : "BLOCKED",
    "fullInstalledExecution": "NOT_RUN",
    "reason": trusted
      ? "Accessibility available; no macOS native dialog/provider harness has executed"
      : "Hosted runner test process is not a trusted accessibility client",
    "prompted": false,
    "changedPrivacySettings": false,
    "documentation": "https://developer.apple.com/documentation/applicationservices/1460720-axisprocesstrusted"
]
let data = try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
print(String(decoding: data, as: UTF8.self))
