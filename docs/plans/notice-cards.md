# App notices in the chat: clear, calm cards (T-1425)

Owner order, 2026-12-25, with a screenshot of a "Pemberitahuan" card: "pada component itu berikan ui, ux, grafis dan detailing yang lebih baik".

## What is wrong today
The card prints the raw text the app wrote for the manager: English, helper ids, a full path over three lines, a `[watch …]` line with a shell command. He cannot tell whether he must do something (almost never), what happened, or to whom. Two notices share one card.

## What he should see
At a glance: what happened, in his language, to which helper, and who handles it. Everything else one press away.

```
┌──────────────────────────────────────────────────────────┐
│ (⚠) Dua helper mengubah berkas yang sama                  │
│     [face] coder  [face] tester   ▢ web.ideas.read.test.ts│
│     Ditangani manajer · baru saja              Rincian ⌄  │
│ ──────────────────────────────────────────────────────── │
│ (◷) [face] tester sudah bekerja 10 dari 40 menit          │
│     Satu perintah berjalan lama                           │
│     Ditangani manajer · baru saja              Rincian ⌄  │
└──────────────────────────────────────────────────────────┘
```

## Rules
1. **One notice, one row.** A text that holds several (blank line + `[claude-manager] `, or a `[watch …]` line) is split; rows that came together share one card with a thin divider.
2. **Title** = one plain sentence in the page's language, at most two lines. No ids, no path, no command, no rule name, no "[watch]".
3. **Things as things, not text.** A helper is its face and role name; when the page knows the helper it opens its panel. When the title starts with the one helper's role, that chip is the title's first word and is not repeated below. A file is a chip with an icon and its base name (a long one cut in the middle, the ending kept), full path in the tooltip, and opens as other files in the chat do. A task is its colour dot and short name when known, else its number. A time span or count is part of the sentence.
4. **Who handles it** is always said in small quiet words: "Ditangani manajer" / "Handled by the manager", or "Untuk Anda" / "For you" only when he must really act.
5. **Rincian / Details** opens the exact original text below the footer, monospace-free prose, with Copy at the panel's top right. Nothing above it moves. Nothing is lost or hidden without that button. A row whose title already says everything has no Details button only when the original adds nothing.
6. **Icon and tone per kind**, in a 28 px round tinted plate; colour is never the only cue:

| Kind | Icon idea | Tone |
|---|---|---|
| helpers change the same file | git-compare / files | warning |
| a helper runs long, is stuck, repeats itself (`[watch …]`) | timer / rotate | warning; neutral while inside its time |
| reminder due | bell | info |
| connection switched | plug | info; warning when none is left |
| host restarted, chat restarted after a crash | refresh | neutral; warning after a crash |
| the owner's own action (moved, comment, approved, denied, sleep on/off) | check / moon / message | neutral |
| scheduled job | calendar-clock | info |
| high token use | gauge | warning |
| taking over | arrow-right-left | neutral |
| anything unknown | info | neutral |

7. **Unknown text is never guessed.** It keeps its own words, in the new look: first sentence as the title when it is short, the rest under Details; else the title "Catatan dari aplikasi" / "A note from the app" with the whole text below, folded past about four lines, and Copy in the footer.
8. The badge "Pemberitahuan" and the sender name "claude-manager" go: the icon plate and the sentence say it. For a screen reader the article is still named "Notice from claude-manager".
9. Order, report, message and approval cards keep their content and actions; they get the same plate, spacing and time/copy placement so all system cards look like one family.

## Look
- Same radius, border and spacing tokens as the report card (`answer.parts.tsx`), a quiet surface, no shadow for notices. Title 14 px medium, second line 13 px muted; the footer is 12 px muted, who handles it and the time on the left, Details on the right, with tabular numbers.
- Copy is always visible in the opened panel; in a footer it appears on hover or focus with a mouse and is always there on touch.
- Works from 320 px: the title has the full width and the footer stays on one line. Touch targets 44 px, invisible around chips 26 px high. Light and dark both reach 4.5:1 for text, 3:1 for the plate icon.
- Only the existing entry fade; none with reduced motion.

## Build
- `src/web/lib/notice.view.ts` (new, pure): `noticeViews(text): NoticeView[]`, `NoticeView = { kind; title; line?; helpers?: {role; id?}[]; files?: string[]; tasks?: number[]; forYou: boolean; raw: string; tone }`.
- `src/web/components/chat.notice.tsx` (new): draws them. `chat.system.tsx` uses it for `kind: "notice"`.
- `classifySystemMessage`, the quiet one-line notes for the manager (`isForManager`) and the approval card's behaviour do not change.
- The texts come from the host's own functions (`clashNote`, `watchText`, …). Tests build every sample by calling those functions, so a changed wording fails a test instead of silently falling back.
