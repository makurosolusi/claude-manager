/**
 * The environment for a Windows PowerShell 5.1 we start. When claude-manager itself was started from PowerShell 7, it
 * inherits PSModulePath with the modules of 7 first, which 5.1 cannot load (Get-FileHash, ConvertTo-Json and others then
 * fail). Without the variable 5.1 builds its own. Windows ignores the case of the name.
 */
export const windowsPowerShellEnv = (env: Record<string, string | undefined> = process.env): Record<string, string | undefined> =>
  Object.fromEntries(Object.entries(env).filter(([name]) => name.toLowerCase() !== "psmodulepath"));
