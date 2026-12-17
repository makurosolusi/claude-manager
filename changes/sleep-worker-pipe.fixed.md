**A worker can no longer toggle sleep through a shell.** Piping `claude-manager sleep on` into `bash`, `sh -c`, a here-string or `xargs` is now blocked for workers just like the plain command.
