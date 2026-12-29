import AppKit

// The scenes in AppKit for reading a text of which most is out of view. Reading is no event; that nobody scrolled for it is.

/// 600 lines, about 32,000 characters. The page builds the same ones.
private let longText = (1...600).map { "Line \($0): " + ($0.isMultiple(of: 10) ? "Grüße from the harbour 🚢, the last boat is in." : "the tide came in and went out, nothing else.") }.joined(separator: "\n")

@MainActor let appKitReading: [String: Maker] = [
  "read-long": { s in
    let scroll = NSTextView.scrollableTextView(), text = scroll.documentView as! NSTextView
    text.string = longText
    text.setAccessibilityLabel("Notes")
    text.setSelectedRange(NSRange(location: 0, length: 0))
    s.seen = { [unowned scroll] in scroll.contentView.bounds.minY < 1 ? "top" : "scrolled" }
    s.laidOut = { [unowned s, unowned scroll] in s.watch(scroll.contentView) }
    return column(label("Notes"), sized(scroll, 400, 300))
  },
  "read-table": { s in column(table(s, ["Name", "City", "Count"], (1...200).map { ["Row \($0)", "Bali", "\($0)"] })) },
  "read-secret": { s in
    let user = NSTextField(string: "Rina"), password = NSSecureTextField(string: "Rahasia-77")
    user.setAccessibilityLabel("User")
    password.setAccessibilityLabel("Password")
    // As in every form that knows the name already: the keyboard is in the password.
    s.laidOut = { [unowned s, unowned password] in s.window.makeFirstResponder(password) }
    return column(row(label("User"), sized(user, 200, 24)), row(label("Password"), sized(password, 200, 24)))
  },
]
