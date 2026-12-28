// Who is calling, and who really pressed: both answered by macOS itself, never by a name. Every failure means "no".
import CryptoKit
import Foundation
import Security
import ServiceManagement

private let dashboardId = "com.makuro.claude-manager"
private let dashboardJob = "dev.claude-manager.dashboard"

private func requirement(_ text: String) -> SecRequirement? {
  var r: SecRequirement?
  return SecRequirementCreateWithString(text as CFString, [], &r) == errSecSuccess ? r : nil
}
private func guest(_ attributes: [CFString: Any]) -> SecCode? {
  var c: SecCode?
  return SecCodeCopyGuestWithAttributes(nil, attributes as CFDictionary, [], &c) == errSecSuccess ? c : nil
}

/// SHA-1 of the certificate this helper is signed with; nil when it is unsigned, ad hoc or damaged.
let ownLeaf: String? = {
  var me: SecCode?, file: SecStaticCode?, info: CFDictionary?
  guard SecCodeCopySelf([], &me) == errSecSuccess, let me, SecCodeCheckValidity(me, [], nil) == errSecSuccess,
        SecCodeCopyStaticCode(me, [], &file) == errSecSuccess, let file,
        SecCodeCopySigningInformation(file, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
        let leaf = ((info as? [CFString: Any])?[kSecCodeInfoCertificates] as? [SecCertificate])?.first else { return nil }
  return Insecure.SHA1.hash(data: SecCertificateCopyData(leaf) as Data).map { String(format: "%02x", $0) }.joined()
}()

/// The pid launchd runs the dashboard under. The call is deprecated, but it is the only one that answers this without a shell.
func dashboardPid() -> pid_t? {
  let job = SMJobCopyDictionary(kSMDomainUserLaunchd, dashboardJob as CFString)?.takeRetainedValue() as? Json
  return (job?["PID"] as? NSNumber)?.int32Value
}

/// Our program, signed with our own certificate.
func signedAsDashboard(_ token: Data) -> Bool {
  guard let leaf = ownLeaf, let rule = requirement("identifier \"\(dashboardId)\" and certificate leaf = H\"\(leaf)\""),
        let code = guest([kSecGuestAttributeAudit: token]) else { return false }
  return SecCodeCheckValidity(code, [], rule) == errSecSuccess
}

/// Both checks: the signature alone is not enough, since `BUN_BE_BUN` makes the same program run anyone's script.
func isDashboard(_ fd: Int32) -> Bool {
  var token = audit_token_t(), size = socklen_t(MemoryLayout<audit_token_t>.size)
  guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) == 0, size == MemoryLayout<audit_token_t>.size else { return false }
  let pid = audit_token_to_pid(token)
  guard pid > 0, let job = dashboardPid(), job == pid else { return false }
  return signedAsDashboard(withUnsafeBytes(of: &token) { Data($0) })
}

/// The program file behind a pid, from the kernel.
func programPath(_ pid: pid_t) -> String? {
  var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
  return proc_pidpath(pid, &path, UInt32(path.count)) > 0 ? String(cString: path) : nil
}
/// By its path, which macOS protects; the owner name in the window list is any program's to choose.
func isWindowServer(_ pid: pid_t) -> Bool { programPath(pid) == "/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer" }

private let sharingPath = "/System/Library/CoreServices/RemoteManagement/ScreensharingAgent.bundle/Contents/MacOS/ScreensharingAgent"

/// The source of a click or key: 0 is the hardware; else only Apple's own Screen Sharing, by path and Apple's signature.
func isOwnersHand(sourcePid: Int64) -> Bool {
  if sourcePid == 0 { return true }
  guard let pid = pid_t(exactly: sourcePid), pid > 0, programPath(pid) == sharingPath,
        let rule = requirement("identifier \"com.apple.screensharing.agent\" and anchor apple"),
        let code = guest([kSecGuestAttributePid: pid]) else { return false }
  return SecCodeCheckValidity(code, [], rule) == errSecSuccess
}
