/**
 * Single source of truth for whether the Pi Desktop window is currently in the
 * foreground (focused and visible). Used by unread aggregation logic so that
 * messages arriving while the app is blurred, minimized or hidden to tray are
 * still counted as unread.
 */

type WindowFocusListener = (focused: boolean) => void

let focused = true
let trackerInstalled = false
const listeners = new Set<WindowFocusListener>()

function readVisibilityFocus(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return true
  }
  if (document.visibilityState === 'hidden') return false
  return typeof document.hasFocus === 'function' ? document.hasFocus() : true
}

function setFocused(next: boolean): void {
  if (next === focused) return
  focused = next
  for (const listener of Array.from(listeners)) {
    try {
      listener(next)
    } catch (err) {
      console.error('[window-focus] Listener failed:', err)
    }
  }
}

function installFocusTracker(): void {
  if (
    trackerInstalled ||
    typeof window === 'undefined' ||
    typeof document === 'undefined'
  ) {
    return
  }
  trackerInstalled = true

  focused = readVisibilityFocus()
  let windowHasFocus = focused

  window.addEventListener('focus', () => {
    windowHasFocus = true
    setFocused(document.visibilityState !== 'hidden')
  })

  window.addEventListener('blur', () => {
    windowHasFocus = false
    setFocused(false)
  })

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      setFocused(false)
      return
    }
    // When restoring from minimized / tray, visibility becomes visible before
    // the window necessarily regains focus. Keep tracking focus events.
    windowHasFocus =
      typeof document.hasFocus === 'function' ? document.hasFocus() : windowHasFocus
    setFocused(windowHasFocus)
  })

  window.addEventListener('pageshow', () => {
    windowHasFocus = readVisibilityFocus()
    setFocused(windowHasFocus)
  })
}

installFocusTracker()

export function isWindowFocused(): boolean {
  installFocusTracker()
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    return false
  }
  return focused
}

export function subscribeWindowFocus(
  listener: WindowFocusListener
): () => void {
  installFocusTracker()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
