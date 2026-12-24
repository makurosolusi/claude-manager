# Tasks and requests: own pages and a timeline

Owner, 25 December 2026 (his words, with a picture of the workspace): "task atau tugas sudah memiliki halamannya sendiri (tambahkan juga di sidebar menu task, ini kumpulan semua task semua project), lalu juga tambahkan selain tombol tugas di masing masing project ada juga tombol permintaan saya yang memiliki halamannya sendiri lalu juga tambahkan menu di sidebar untuk permintaan saya disana juga berkumpulnya semua permintaan saya ... lalu di masing masing tugas dan permintaan saya di masing masing project dan secara globalnya buatkan timeline view jadi aku bisa tracking setiap tugas dan permintaan setiap timelinenya beserta dengan statusnya".

Why: he wants to follow how the app, a project and everything together moves forward, without asking.

## What he gets
1. **Main menu (far-left rail):** two new entries, "Tasks" (Tugas) and "My requests" (Permintaan saya). Each collects every project.
2. **In a project (bottom of the workspace sidebar):** "My requests" beside the existing "Tasks" button. Opens a full page like Tasks does, for that project only.
3. **Timeline** as one more view on all four: Tasks and My requests, for a project and for all.

The card "Permintaan Anda" and the card "Tugas" beside the chat both stay as they are (his answer on Q-23).

## The timeline
- One row per request; its bar is cut into pieces by state over time: waiting, working, waiting for him, stuck, to be checked, done. Always colour plus a word or icon, never colour alone.
- A request opens to its tasks, each with its own bar. On the Tasks page the row is a task.
- Marks on the bar: sent back, put off, decision, finished. A click opens the request's or task's existing details.
- Scale: day, week, month; "today" line; back to today. Default: the last 7 days, and everything unfinished whenever it started.
- For all projects: grouped by project, each group with one summary line (asked, finished, still open in the range).
- Never invent: history starts 12 December 2026. Before that, or where a state is unknown, say so.
- Phone: the same rows as a vertical list per day; no sideways-only page.
- Same filter chips and state words as the requests card.

## Limits
- Read from what is already stored (`tasks`, `task_history`, `task_runs`). No new recording unless the plan proves a gap.
- About 1,300 tasks and 4,000 state changes today: fetch by range and page; nothing polls the whole history.
- One project may be stored under two spellings of the same folder (`/Users/bip/projects/...` and `/Users/bip/Projects/...`): it must show as one project.
- Hidden or private projects and privacy mode behave as on the other global pages.
- English and Indonesian complete; accessible names; keyboard.
- Reuse `tasks.view`, `requests.*` and their hooks; no second copy of a list.

## Order
1. Pages and menu entries (usable on their own). 2. Timeline read and view for a project. 3. Timeline for all projects. Each step is installed when it is checked.
