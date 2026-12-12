# todo-sandbox

A tiny todo list for the terminal. Data lives in a JSON file (`.todo.json`, or the path in `TODO_FILE`).

## Commands
| Command | What it does |
|---|---|
| `todo add <text> [--due YYYY-MM-DD] [--tag a,b]` | add a todo |
| `todo list [--all] [--tag t] [--page N] [--size N]` | list open todos, 10 per page |
| `todo search <text> [--page N] [--size N]` | find todos by text, 10 per page |
| `todo done <id>` | mark a todo done |
| `todo rm <id>` | remove a todo |
| `todo stats` | count open, done and overdue todos |

## Flags
| Flag | Meaning |
|---|---|
| `--all` | include done todos |
| `--tag` | only todos with this tag (case-insensitive) |
| `--due` | due date, `YYYY-MM-DD` |
| `--page`, `--size` | page number (from 1) and rows per page |

Exit codes: 0 ok, 1 failure (for example an unknown id), 2 usage error.

Set `TODO_NOW` to an ISO date to pin "today" (used by tests).
