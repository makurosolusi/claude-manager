// `.agent` files opened from Finder, Mail or AirDrop (Info.plist declares the type). Only {name, text} crosses into
// the page, which pulls it with {type:"takeAgentFiles"} (WorkspaceBridge.swift); a file path never does.
import Foundation

enum AgentFileQueue {
    /// Agent files are at most 4 MiB (SCH/06-agent-file-design.md); bigger ones are never read.
    static let maxBytes = 4 * 1024 * 1024
    /// Opening a pile of files at once queues no more than this many.
    static let maxPending = 16
    /// The window event the page listens for; it carries no data, the page then pulls the queue.
    static let eventName = "cm-agent-files"

    private static var pending: [[String: String]] = []

    /// Reads each file (size-checked first, UTF-8 only) and queues `{name: basename, text}`; returns whether anything was queued.
    static func add(_ urls: [URL]) -> Bool {
        var added = false
        for url in urls where url.isFileURL && pending.count < maxPending {
            let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? Int.max
            guard size <= maxBytes else { NSLog("claude-manager: \(url.lastPathComponent) is over 4 MiB, not opened"); continue }
            guard let data = try? Data(contentsOf: url), data.count <= maxBytes, let text = String(data: data, encoding: .utf8) else {
                NSLog("claude-manager: \(url.lastPathComponent) could not be read as UTF-8 text, not opened")
                continue
            }
            pending.append(["name": url.lastPathComponent, "text": text])
            added = true
        }
        return added
    }

    /// The queued files, which are forgotten once taken.
    static func take() -> [[String: String]] {
        defer { pending = [] }
        return pending
    }
}
