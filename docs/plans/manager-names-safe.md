# Manager names that can't be mixed up (T-1967)

Owner (2026-12-27): "untuk nama nama manager apak ada kemungkinan tertukar , tertabrak , salah sasaran , salah sangka dan lainnya ? apakan ada metode dan fitur untuk mengantisipasinya ?"

Managers now carry people's names (docs/plans/manager-people.md). People's names are also the owner's name, his friends' names and ordinary words, so three things that were harmless with animals are not any more.

## What was measured (the app's own lookup, made-up managers)

- `nisa` reaches **annisa**, and `indah` reaches **bayu**, because Bayu's task text says "P-indah server". `resolveEntry` falls back to "contains this text" over name, project, device and task, and takes a single hit.
- `lena`, asked from this computer, silently takes the Lena of this computer although the laptop has one too.
- `ownerNamed` (the gate that lets a manager write to another project) counts a call name anywhere in the owner's words. "tampilan yang indah" or "bulan April" opens the gate to managers Indah and April.
- "malik" is on the list, so a manager can get the owner's own name.
- Two computers with 7 managers each share at least one name 41 % of the time (3 each: 9 %, 15 each: 93 %).
- 13 pairs on the list differ by one letter or contain each other (nisa/annisa, rina/rini, lisa/nisa, bayu/ayu, ...).

Already right, keep: names are unique on a device (old names included), a full address `name@project.device` means one manager, a current name beats an old one, several matches are refused with their addresses, a sender's shown identity never comes from the message.

## Rules

1. **A message reaches only a manager named exactly.** Handle, call name or former name, `name@project`, `name@project.device`, an old address, or the whole project, label or owner-given name when it fits one manager. Part of a word or of a task text never picks anyone.
2. **Unclear is refused, with help.** The refusal lists up to 5 managers it may have meant (same name, close name, contains) as full address + task, and says: use the full address; ask the owner which one when his words do not say. Several with one name: only the asker's own project on the same device narrows it, no longer "same device".
3. **The sender sees whom it reached.** Opening a thread answers with the display name and full address of each target.
4. **The owner's words open a door only when they clearly name that manager.** A name counts when exactly one known manager has it (current names before former ones). An ordinary word or the name of a person (the owner, a linked person) counts only as `@name`, or when the same message also names its project or device. A full address stays as it is.
5. **New names avoid confusion.** An automatic name is never the owner's name, a linked person's or device's name, or an agent's nickname. It also skips names managers on linked devices have, and names one letter away from or contained in a name in use here. When the list runs out, the last two rules give way first (closeness, then linked devices); the first never does, then comes the number suffix.
6. **Renaming**: a name that is another manager's former name is refused like a current one, with the same kind of message. The owner may choose any other name, his own included.
7. Nobody is renamed by this change. The list, its order and every face stay.
