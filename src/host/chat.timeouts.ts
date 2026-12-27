// Timeouts and size limits of the chat child (spec §5): stop sequence, control-request acks, exit drain.

/** Stop sequence (spec §5.3): close stdin, then SIGINT, SIGTERM and SIGKILL to the child's group, each after its wait. */
export const STOP_SIGINT_AFTER_MS = 10_000;
export const STOP_SIGTERM_AFTER_MS = 5_000;
export const STOP_SIGKILL_AFTER_MS = 3_000;
/** How long the exit report waits for stdout/stderr to drain once the child is gone (a stray grandchild may hold them). */
export const DRAIN_AFTER_EXIT_MS = 2_000;
/** How long `interrupt()` waits for the control_response ack before falling back to SIGINT. */
export const INTERRUPT_ACK_MS = 3_000;
/** How long `stopTask()` waits for the control_response ack before it throws. */
export const STOP_TASK_ACK_MS = 5_000;
/** How long `setModel()` waits for the control_response ack before it throws. */
export const SET_MODEL_ACK_MS = 5_000;
/** How long the effort switch (`apply_flag_settings`) and `appliedEffort()` (`get_settings`) wait for their ack. */
export const SETTINGS_ACK_MS = 5_000;
/** How long `setPermissionMode()` waits for the control_response ack before it falls back. */
export const SET_PERMISSION_MODE_ACK_MS = 5_000;
/** How long `cancelMessage()` waits for the control_response ack before the message counts as read. */
export const CANCEL_MESSAGE_ACK_MS = 5_000;
/** Characters of stderr kept for the exit report. */
export const STDERR_TAIL_MAX = 8192;
/** Max user message (spec §5.3). */
export const USER_MESSAGE_MAX_BYTES = 32 * 1024;

export interface ChatTimeouts {
  sigintAfterMs: number;
  sigtermAfterMs: number;
  sigkillAfterMs: number;
  interruptAckMs: number;
  stopTaskAckMs: number;
  setModelAckMs: number;
  settingsAckMs: number;
  setPermissionModeAckMs: number;
  cancelMessageAckMs: number;
}
