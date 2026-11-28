// claude-manager mod (PLAN/15 §5.2): subagent routing, the plan-mode guard, the terminal budget gate and /cm.
// It only READS the host's state file (CLAUDE_MANAGER_MOD_STATE); it never writes config or state.
// It never registers `tool.check` or `tool.call`: the security guard is not seated on individual accounts (PLAN/14 S8),
// so a permission hook here could override the policy floor. Permission decisions stay in the policy hook and host.
// Every hook fails open: a missing or broken state file, or any error, passes the event through unchanged.

const REFRESH_MS = 5000
const ALIAS = { basic: 'haiku', work: 'sonnet', think: 'opus' }
/** Built-in subagents routed when the Agent call names no model, and the tier each goes to. */
const ROUTED = { Explore: 'basic', 'general-purpose': 'work' }
const DROP_REASON = "claude-manager: today's budget is used up. Add +$5 in the dashboard."
const COMMAND = 'cm'

let state = null
let sessionId = ''
let loadedAt = 0

async function statePath($) {
  return (await $.env.get('CLAUDE_MANAGER_MOD_STATE')) || `${$.plugin.root}/../../host/mod/state.json`
}

/** Reads the state file and the session id; a missing or broken file leaves no state (pass-through). */
async function load($) {
  loadedAt = Date.now()
  try {
    sessionId = (await $.session.id()) || ''
  } catch {
    // fail open: without an id only the global settings apply
    sessionId = ''
  }
  try {
    const s = JSON.parse(await $.fs.read(await statePath($)))
    state = s && typeof s === 'object' && s.version === 1 ? s : null
  } catch {
    // fail open: no state file (host not running yet) or unparsable JSON means no routing and no gate
    state = null
  }
}

/** Re-reads at most every REFRESH_MS. */
async function refresh($) {
  if (Date.now() - loadedAt >= REFRESH_MS) await load($)
}

const mine = () => (state && state.perManager && sessionId && state.perManager[sessionId]) || null
const tierModel = (s, tier) => (s.tiers && typeof s.tiers[tier] === 'string' && s.tiers[tier]) || ALIAS[tier]
/** Resolves a tier alias to the full id in state; any other name is returned as is. */
function resolve(s, model) {
  for (const tier of Object.keys(ALIAS)) if (model === ALIAS[tier]) return tierModel(s, tier)
  return model
}
/** True when `model` is above the work tier (an Opus alias or id, or the think tier's id). */
const aboveWork = (s, model) => /opus/i.test(model) || model === tierModel(s, 'think')

/** The model an Agent spawn should get, or undefined to leave it as the call asked. */
function spawnModel(s, m, e) {
  if (!s || s.routing === 'off' || e.resume || e.fork || e.isTeammate) return undefined
  // Custom agents (plugins, agent files) are the owner's choice; only the engine's built-ins are routed.
  if (!e.provider || e.provider.plugin !== 'engine') return undefined
  const tier = ROUTED[e.subagentType]
  if (!tier) return undefined
  if (!e.model) return tierModel(s, tier)
  const saver = s.routing === 'saver' || (m && m.saver === true)
  if (saver && aboveWork(s, e.model)) return tierModel(s, 'work')
  return undefined
}

/**
 * The model a main-loop step is pinned to, or undefined. Plan mode makes the main loop ask for Sonnet although the
 * session runs on another model (PLAN/14 §3); pinning every main step to the session's chosen model closes that leak.
 * Subagent steps (`e.agentId`) are left to `agent.spawn`. The pin applies to every main step, chat and terminal alike, so
 * a picker change reaches a running TUI within REFRESH_MS. `turn.step` carries no permission mode (PLAN/14 §2), so
 * plan-mode steps can't be told apart: the picker wins over the TUI's own `/model` while the plan guard is on.
 */
function stepModel(s, m, e) {
  if (!s || s.planGuard !== true || e.agentId || !m || typeof m.model !== 'string' || !m.model) return undefined
  if (e.model === m.model || e.model === resolve(s, m.model)) return undefined
  return m.model
}

const usd = (n) => (typeof n === 'number' && Number.isFinite(n) ? `$${n.toFixed(2)}` : null)
function spendLine(label, spent, limit) {
  const a = usd(spent)
  const b = usd(limit)
  if (!a && !b) return null
  return `${label}: ${a || '?'}${b ? ` of ${b}` : ''}`
}

/** The /cm text: spend versus limit, routing, model and triage, from the state file only (never /cost output). */
async function cmText($) {
  const s = state
  if (!s) return 'claude-manager: no state yet (the host has not written it, or it is unreadable).'
  const m = mine() || {}
  let model = m.model
  if (!model) {
    try {
      model = await $.session.model()
    } catch {
      // fail open: the line just says unknown
      model = 'unknown'
    }
  }
  const saver = s.routing === 'saver' || m.saver === true
  const lines = [
    'claude-manager',
    spendLine('spend today', s.spentTodayUsd, s.limitTodayUsd),
    spendLine('this manager today', m.spentTodayUsd, m.limitTodayUsd),
    `routing: ${s.routing}${saver && s.routing !== 'saver' ? ' (saver forced by budget)' : ''}`,
    `plan guard: ${s.planGuard ? 'on' : 'off'}`,
    `model: ${model}`,
    `triage: ${s.triage || 'unknown'}`,
    m.dropPrompts ? 'budget: used up, prompts are paused' : null,
  ]
  return lines.filter(Boolean).join('\n')
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    try {
      await load($)
      await $.command.register({ name: COMMAND, description: 'claude-manager: spend, routing and model', immediate: true })
    } catch {
      // fail open: the session starts without /cm
    }
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    let model
    try {
      await refresh($)
      model = spawnModel(state, mine(), e)
    } catch {
      // fail open: spawn as the call asked
      model = undefined
    }
    return next(model ? { ...e, model } : e)
  })

  on('turn.step', async function* ($, e, next) {
    let model
    try {
      await refresh($)
      model = stepModel(state, mine(), e)
    } catch {
      // fail open: the step runs on the model it asked for
      model = undefined
    }
    return yield* next(model ? { ...e, model } : e)
  })

  on('prompt.submit', async ($, e, next) => {
    let drop = false
    try {
      await refresh($)
      const m = mine()
      drop = !!(m && m.dropPrompts === true) && !(e.command && e.command.name === COMMAND)
    } catch {
      // fail open: a broken gate lets the prompt through (the host still pauses at the budget)
      drop = false
    }
    return drop ? { drop: DROP_REASON } : next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e, next) => {
    let text
    try {
      await refresh($)
      text = await cmText($)
    } catch {
      // fail open: let the engine answer the command
      text = undefined
    }
    return text === undefined ? next(e) : { text }
  })
}
