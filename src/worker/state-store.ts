import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type {
  AppSettings,
  SessionSource,
  ThinkingLevel,
  Workspace
} from '../shared/models'

export interface PersistedSessionMeta {
  id: string
  workspaceId: string
  cwd: string
  title: string
  source?: SessionSource
  sessionFile?: string
  model?: { provider: string; providerId?: string; id: string; name: string }
  thinkingLevel: ThinkingLevel
  archived?: boolean
  archivedAt?: number
  createdAt: number
  updatedAt: number
}

export interface PersistedAppState {
  workspaces: Workspace[]
  sessions: Record<string, PersistedSessionMeta>
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: 'dark',
  fontSize: 'md',
  sendShortcut: 'enter',
  defaultMessageSendMode: 'steer',
  defaultThinkingLevel: 'medium',
  autoCollapseThinking: true,
  autoExpandRunningTool: true,
  notificationSoundEnabled: true,
  enabledPlugins: {
    'pi-bot': true,
    'pi-subagent': true,
    'pi-im': true,
    'pi-without-tun': true,
    'demo-checklist': true,
    'git-diff-lens': true,
    'prompt-snippets': false
  },
  deletedPlugins: []
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8')
  renameSync(tmpPath, filePath)
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!existsSync(filePath)) return fallback
    const raw = readFileSync(filePath, 'utf-8')
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export class WorkerStateStore {
  private state: PersistedAppState
  private settings: AppSettings

  constructor(
    private readonly appStatePath: string,
    private readonly settingsPath: string,
    defaultWorkspacePath: string
  ) {
    this.state = readJsonSafe<PersistedAppState>(appStatePath, {
      workspaces: [],
      sessions: {}
    })
    if (!Array.isArray(this.state.workspaces)) {
      this.state.workspaces = []
    }
    if (!this.state.sessions || typeof this.state.sessions !== 'object') {
      this.state.sessions = {}
    }

    // Seed current repo workspace on very first launch if empty
    if (this.state.workspaces.length === 0 && defaultWorkspacePath) {
      const now = Date.now()
      const name = defaultWorkspacePath.split(/[\\/]/).filter(Boolean).pop() || 'Workspace'
      this.state.workspaces.push({
        id: `ws-${now}`,
        name,
        path: defaultWorkspacePath,
        createdAt: now,
        lastOpenedAt: now
      })
      this.saveState()
    }

    const loadedSettings = readJsonSafe<Partial<AppSettings>>(settingsPath, {})
    this.settings = {
      ...DEFAULT_APP_SETTINGS,
      ...loadedSettings,
      notificationSoundEnabled: loadedSettings.notificationSoundEnabled !== false,
      defaultMessageSendMode:
        loadedSettings.defaultMessageSendMode === 'follow_up' ? 'follow_up' : 'steer',
      enabledPlugins: {
        ...DEFAULT_APP_SETTINGS.enabledPlugins,
        ...(loadedSettings.enabledPlugins ?? {})
      },
      deletedPlugins: Array.isArray(loadedSettings.deletedPlugins)
        ? loadedSettings.deletedPlugins
        : []
    }
  }

  getSettings(): AppSettings {
    return structuredClone(this.settings)
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const nextDefaultMessageSendMode =
      patch.defaultMessageSendMode !== undefined
        ? patch.defaultMessageSendMode === 'follow_up'
          ? 'follow_up'
          : 'steer'
        : this.settings.defaultMessageSendMode
    this.settings = {
      ...this.settings,
      ...patch,
      notificationSoundEnabled:
        patch.notificationSoundEnabled !== undefined
          ? patch.notificationSoundEnabled !== false
          : this.settings.notificationSoundEnabled !== false,
      defaultMessageSendMode: nextDefaultMessageSendMode,
      enabledPlugins: {
        ...this.settings.enabledPlugins,
        ...(patch.enabledPlugins ?? {})
      },
      deletedPlugins:
        patch.deletedPlugins !== undefined
          ? [...patch.deletedPlugins]
          : this.settings.deletedPlugins
    }
    writeJsonAtomic(this.settingsPath, this.settings)
    return this.getSettings()
  }

  listWorkspaces(): Workspace[] {
    return this.state.workspaces.map((w) => ({ ...w }))
  }

  getWorkspace(id: string): Workspace | undefined {
    return this.state.workspaces.find((w) => w.id === id)
  }

  addWorkspace(path: string, name?: string): Workspace {
    const cleanPath = path.trim()
    const existing = this.state.workspaces.find(
      (w) => w.path.toLowerCase() === cleanPath.toLowerCase()
    )
    if (existing) {
      existing.lastOpenedAt = Date.now()
      if (name?.trim()) existing.name = name.trim()
      this.saveState()
      return { ...existing }
    }
    const now = Date.now()
    const cleanName =
      name?.trim() || cleanPath.split(/[\\/]/).filter(Boolean).pop() || 'New Workspace'
    const ws: Workspace = {
      id: `ws-${now}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      path: cleanPath,
      createdAt: now,
      lastOpenedAt: now
    }
    this.state.workspaces.unshift(ws)
    this.saveState()
    return { ...ws }
  }

  removeWorkspace(workspaceId: string): string[] {
    this.state.workspaces = this.state.workspaces.filter((w) => w.id !== workspaceId)
    const removedSessionIds: string[] = []
    for (const [sid, meta] of Object.entries(this.state.sessions)) {
      if (meta.workspaceId === workspaceId) {
        removedSessionIds.push(sid)
        delete this.state.sessions[sid]
      }
    }
    this.saveState()
    return removedSessionIds
  }

  reorderWorkspaces(workspaceIds: string[]): Workspace[] {
    if (!Array.isArray(workspaceIds) || workspaceIds.length === 0) {
      return this.listWorkspaces()
    }
    const byId = new Map(this.state.workspaces.map((w) => [w.id, w]))
    const ordered: Workspace[] = []
    const seen = new Set<string>()
    for (const id of workspaceIds) {
      const ws = byId.get(id)
      if (ws && !seen.has(id)) {
        ordered.push(ws)
        seen.add(id)
      }
    }
    for (const ws of this.state.workspaces) {
      if (!seen.has(ws.id)) {
        ordered.push(ws)
      }
    }
    this.state.workspaces = ordered
    this.saveState()
    return this.listWorkspaces()
  }

  listSessionMetas(workspaceId?: string): PersistedSessionMeta[] {
    return Object.values(this.state.sessions)
      .filter((s) => (workspaceId === undefined ? true : s.workspaceId === workspaceId))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  getSessionMeta(sessionId: string): PersistedSessionMeta | undefined {
    const m = this.state.sessions[sessionId]
    return m ? { ...m } : undefined
  }

  upsertSessionMeta(meta: PersistedSessionMeta): void {
    this.state.sessions[meta.id] = { ...meta }
    this.saveState()
  }

  deleteSessionMeta(sessionId: string): PersistedSessionMeta | undefined {
    const existing = this.state.sessions[sessionId]
    if (!existing) return undefined
    delete this.state.sessions[sessionId]
    this.saveState()
    return existing
  }

  private saveState(): void {
    writeJsonAtomic(this.appStatePath, this.state)
  }
}
