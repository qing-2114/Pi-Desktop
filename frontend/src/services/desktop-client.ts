import type { PiDesktopAPI } from '@shared/protocol'

declare global {
  interface Window {
    piDesktop?: PiDesktopAPI
  }
}

export function getDesktopAPI(): PiDesktopAPI | null {
  if (typeof window !== 'undefined' && window.piDesktop) {
    return window.piDesktop
  }
  return null
}

export function isElectronRuntime(): boolean {
  return getDesktopAPI() !== null
}

export function getSchedulerAPI(): PiDesktopAPI['scheduler'] | null {
  return getDesktopAPI()?.scheduler ?? null
}
