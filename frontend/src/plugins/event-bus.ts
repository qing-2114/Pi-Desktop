type PluginEventHandler = (payload: unknown, sessionId?: string) => void

const listeners = new Map<string, Set<PluginEventHandler>>()

function makeKey(pluginId: string, event: string): string {
  return `${pluginId}::${event}`
}

export function subscribePluginEvent(
  pluginId: string,
  event: string,
  handler: PluginEventHandler
): () => void {
  const key = makeKey(pluginId, event)
  let set = listeners.get(key)
  if (!set) {
    set = new Set()
    listeners.set(key, set)
  }
  set.add(handler)
  return () => {
    const curr = listeners.get(key)
    if (!curr) return
    curr.delete(handler)
    if (curr.size === 0) {
      listeners.delete(key)
    }
  }
}

export function emitPluginEvent(
  pluginId: string,
  event: string,
  payload: unknown,
  sessionId?: string
): void {
  const set = listeners.get(makeKey(pluginId, event))
  if (!set || set.size === 0) return
  for (const handler of Array.from(set)) {
    try {
      handler(payload, sessionId)
    } catch (err) {
      console.error(`[plugin-event-bus] Handler error for ${pluginId}:${event}:`, err)
    }
  }
}
