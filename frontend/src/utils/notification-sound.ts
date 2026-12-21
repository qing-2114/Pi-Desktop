/**
 * Lightweight notification chime synthesized with the Web Audio API.
 *
 * Design goals:
 * - No heavy audio assets / dependencies; a short, soft two-tone chime.
 * - Built-in cooldown debounce so bursty bot group messages or multiple
 *   finishing turns never stack into an annoying overlapping cacophony.
 * - Centralized enable flag mirrored from AppSettings.notificationSoundEnabled.
 */

export const NOTIFICATION_SOUND_COOLDOWN_MS = 1500

let audioContext: AudioContext | null = null
let lastPlayedAt = 0
let soundEnabled = true

type AudioContextCtor = typeof AudioContext

function resolveAudioContextCtor(): AudioContextCtor | undefined {
  if (typeof window === 'undefined') return undefined
  const w = window as typeof window & {
    webkitAudioContext?: AudioContextCtor
  }
  return w.AudioContext ?? w.webkitAudioContext
}

function ensureAudioContext(): AudioContext | null {
  if (audioContext && audioContext.state !== 'closed') {
    return audioContext
  }
  const Ctor = resolveAudioContextCtor()
  if (!Ctor) return null
  try {
    audioContext = new Ctor()
    return audioContext
  } catch (err) {
    console.warn('[notification-sound] Web Audio unavailable:', err)
    return null
  }
}

function playChimeNote(
  ctx: AudioContext,
  frequency: number,
  startAt: number,
  duration: number,
  peakGain: number
): void {
  try {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(frequency, startAt)
    gain.gain.setValueAtTime(0.0001, startAt)
    gain.gain.exponentialRampToValueAtTime(peakGain, startAt + 0.018)
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(startAt)
    osc.stop(startAt + duration + 0.02)
    osc.onended = () => {
      try {
        osc.disconnect()
        gain.disconnect()
      } catch {
        // ignore disconnect errors after context close
      }
    }
  } catch (err) {
    console.warn('[notification-sound] Failed to schedule chime note:', err)
  }
}

function scheduleChime(ctx: AudioContext): void {
  const startAt = ctx.currentTime + 0.02
  // Soft ascending two-tone chime (G5 -> D6), short and restrained.
  playChimeNote(ctx, 783.99, startAt, 0.18, 0.055)
  playChimeNote(ctx, 1174.66, startAt + 0.11, 0.26, 0.05)
}

export function setNotificationSoundEnabled(enabled: boolean): void {
  soundEnabled = enabled !== false
}

export function isNotificationSoundEnabled(): boolean {
  return soundEnabled
}

/**
 * Play the notification chime.
 * @param options.force - Bypass both the enable flag and cooldown (used by
 *   the settings "试听" preview button).
 */
export function playNotificationSound(options: { force?: boolean } = {}): void {
  const force = options.force === true
  if (!force && !soundEnabled) return

  const now = Date.now()
  if (!force && now - lastPlayedAt < NOTIFICATION_SOUND_COOLDOWN_MS) return

  const ctx = ensureAudioContext()
  if (!ctx) return

  if (!force) {
    lastPlayedAt = now
  }

  if (ctx.state === 'running') {
    scheduleChime(ctx)
    return
  }

  if (ctx.state === 'suspended') {
    void ctx
      .resume()
      .then(() => {
        if (ctx.state === 'running') {
          scheduleChime(ctx)
        }
      })
      .catch(() => {
        // Autoplay policy blocked resume before user gesture; drop rather than queueing stale chimes.
      })
  }
}
