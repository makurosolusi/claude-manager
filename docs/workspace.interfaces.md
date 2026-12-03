# Workspace host interfaces (phase 1, group A)

Host verbs (socket / `hostCall`), all gated like the other manager writes. Wire fields verified on claude 2.1.335
(`test/fixtures/stream-json/real/`).

## Verbs
| Verb | Args | Result | Errors |
|---|---|---|---|
| `send` | `{ managerId, text, uuid, by?, imageIds?: string[] }` | `{ accepted: true }` | 400 bad/too many (max 10) ids, non-image, over 5 MB, terminal manager; 404 unknown manager or upload |
| `approval.answer` | `{ approvalId, decision: "allow"\|"deny", message?, answers?, by, always?: true }` | `Approval` | 400 `always` with a deny or without `suggestions`; 409 already answered |
| `permissionMode` | `{ managerId, mode, by }`, mode one of `default acceptEdits plan auto dontAsk` | `{ manager: ManagerRecord, applied: "live"\|"next-start", reason? }` | 400 other mode (`bypassPermissions` is refused), 404 |

- `imageIds`: UUIDs of files the server staged at `<appDir>/workspace/uploads/<uuid>` (no extension, exact UUID as the file name).
  The host sniffs png/jpeg/gif/webp by magic bytes and sends base64 blocks before the text.
- `always: true`: the approval's `suggestions` go back to Claude as `updatedPermissions` ("Always allow in this project").
  A Protection-matrix deny never reaches an approval (its hook denies first), so deny still wins.
- `permissionMode`: `applied: "live"` = the running child acked within 5 s; `"next-start"` = kept, passed as `--permission-mode` at the next spawn (`reason` says why).

## Data
- `Approval.suggestions?: Record<string, unknown>[]` (the CLI's `permission_suggestions`, e.g. `{type:"setMode",mode:"acceptEdits",destination:"session"}`,
  `{type:"addRules",rules:[{toolName,ruleContent}],behavior:"allow",destination:"localSettings"}`, `{type:"addDirectories",directories,destination}`);
  show "Always allow" only when non-empty. `Approval.always?: true` once answered that way.
- `ManagerRecord.permissionMode?` (owner pick) and `ManagerRecord.sessionId?` (the live Claude session after `/clear`; `id` stays the record key).

## Events (inside `ev`, also replayed from the ring)
- `meta` gains `slashCommands: string[]`, `skills: string[]`, `permissionMode?: string` (from `init`). A new `sessionId` in a later `meta` = `/clear` happened.
- New `{ type: "mode", permissionMode: string }`: the mode changed (the host's own switch after the ack, or the CLI's `status` line, e.g. after "Always" with a `setMode` suggestion). Repeats are dropped.
- `/clear` sent as a normal `send` text: the CLI emits `conversation_reset`, then a new `init` (new `session_id`); the host follows it and resumes that session later.
