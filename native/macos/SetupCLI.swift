// Runs the bundled claude-manager CLI through the login shell, and the shapes of what `claude-manager setup` answers.
import Foundation

enum CLI {
    struct Output { let out: String; let err: String; let code: Int32 }

    static var bundled: URL? { Bundle.main.url(forAuxiliaryExecutable: "claude-manager") }

    /// Runs `claude-manager <args>` in the owner's login shell, so a dashboard or installer it starts gets their PATH (claude, git).
    static func run(_ args: [String]) throws -> Output {
        guard let cli = bundled else {
            throw NSError(domain: "claude-manager", code: 1, userInfo: [NSLocalizedDescriptionKey: "the bundled claude-manager CLI is missing from the app"])
        }
        let shell = ProcessInfo.processInfo.environment["SHELL"].flatMap { $0.isEmpty ? nil : $0 } ?? "/bin/zsh"
        let task = Process()
        task.executableURL = URL(fileURLWithPath: shell)
        task.arguments = ["-l", "-c", "exec \"$0\" \"$@\"", cli.path] + args
        let out = Pipe(), err = Pipe()
        task.standardOutput = out
        task.standardError = err
        task.standardInput = FileHandle.nullDevice
        try task.run()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        let errText = String(decoding: err.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        task.waitUntilExit()
        return Output(out: String(decoding: data, as: UTF8.self), err: errText, code: task.terminationStatus)
    }

    /// A login shell may print its own lines first; the CLI's JSON is the last line that starts with "{".
    static func decode<T: Decodable>(_ type: T.Type, from output: Output) -> T? {
        guard let line = output.out.split(separator: "\n").last(where: { $0.hasPrefix("{") }) else { return nil }
        return try? JSONDecoder().decode(type, from: Data(line.utf8))
    }

    /// Clears the "downloaded from the internet" mark on the app's own files, so macOS lets the bundled program run.
    static func clearDownloadMark() {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/usr/bin/xattr")
        task.arguments = ["-dr", "com.apple.quarantine", Bundle.main.bundlePath]
        task.standardError = FileHandle.nullDevice
        do { try task.run(); task.waitUntilExit() } catch { NSLog("claude-manager: could not clear the download mark: \(error.localizedDescription)") }
    }
}

/// `claude-manager setup status --json`.
struct SetupStatus: Decodable {
    struct Cli: Decodable { let state: String; let conflicts: [String] }
    struct Step: Decodable { let state: String }
    struct Claude: Decodable { let found: Bool; let installCommand: String; let installPage: String }
    let cli: Cli
    let claudeSetup: Step
    let claude: Claude
    var needsSetup: Bool { cli.state != "ok" || claudeSetup.state != "ok" || !claude.found }
}

/// `claude-manager setup apply --json`.
struct ApplyReply: Decodable {
    let ok: Bool
    let errors: [String: String]
    let notes: [String]
    let status: SetupStatus
}
