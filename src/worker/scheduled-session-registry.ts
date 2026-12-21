/**
 * Registry of sessions currently executing a workspace scheduled task.
 * pi-im uses this to avoid sending duplicate slacking notifications —
 * the workspace scheduler itself emits the configured notification payload.
 */
const activeScheduledSessions = new Set<string>()

export function markScheduledTaskSession(sessionId: string): void {
  activeScheduledSessions.add(sessionId)
}

export function unmarkScheduledTaskSession(sessionId: string): void {
  activeScheduledSessions.delete(sessionId)
}

export function isScheduledTaskSession(sessionId: string): boolean {
  return activeScheduledSessions.has(sessionId)
}
