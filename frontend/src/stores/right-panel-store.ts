import { create } from 'zustand'
import type {
  AppEvent,
  GitStatusInfo,
  PreviewFileKind,
  WorkspaceFileContent
} from '@shared/protocol'
import type {
  AssistantBlock,
  AssistantMessage,
  Attachment,
  ChatMessage,
  ModelInfo,
  QuotedTextItem,
  SessionDetail,
  SystemNoticeMessage,
  ThinkingLevel
} from '@/types/models'
import type { PendingDeltaItem } from '@/stores/app-store'
import { useAppStore } from '@/stores/app-store'
import { getDesktopAPI } from '@/services/desktop-client'

export type RightPanelMode =
  | 'files'
  | 'git'
  | 'side-chat'
  | 'browser'
  | 'terminal'
  | (string & {})

export type FileTabViewMode = 'preview' | 'source' | 'diff'

export interface PreviewTab {
  id: string
  source: 'file' | 'snippet' | 'image' | 'pdf'
  title: string
  filePath?: string
  relativePath?: string
  baseDir?: string
  ext?: string
  language?: string
  kind: PreviewFileKind
  content?: string
  dataUrl?: string
  sizeBytes?: number
  truncated?: boolean
  loading?: boolean
  error?: string
  viewMode: FileTabViewMode
}

const WIDTH_STORAGE_KEY = 'pi-desktop-right-panel-width-v1'
const OPEN_STORAGE_KEY = 'pi-desktop-right-panel-open-v1'
export const RIGHT_PANEL_MIN_WIDTH = 340
export const RIGHT_PANEL_DEFAULT_WIDTH = 560

function loadSavedWidth(): number {
  try {
    const raw = localStorage.getItem(WIDTH_STORAGE_KEY)
    const parsed = raw ? Number(raw) : NaN
    if (!Number.isNaN(parsed) && parsed >= RIGHT_PANEL_MIN_WIDTH) {
      return parsed
    }
  } catch {
    // ignore
  }
  return RIGHT_PANEL_DEFAULT_WIDTH
}

function loadSavedOpen(): boolean {
  try {
    const raw = localStorage.getItem(OPEN_STORAGE_KEY)
    if (raw === 'true') return true
    if (raw === 'false') return false
  } catch {
    // ignore
  }
  return true
}

function saveWidth(width: number): void {
  try {
    localStorage.setItem(WIDTH_STORAGE_KEY, String(Math.round(width)))
  } catch {
    // ignore
  }
}

function saveOpen(open: boolean): void {
  try {
    localStorage.setItem(OPEN_STORAGE_KEY, String(open))
  } catch {
    // ignore
  }
}

function inferExtFromPath(pathStr: string): string {
  const clean = pathStr.replace(/\\/g, '/').split('#')[0].split('?')[0]
  const base = clean.split('/').pop() ?? ''
  const idx = base.lastIndexOf('.')
  return idx > 0 ? base.slice(idx + 1).toLowerCase() : ''
}

function inferNameFromPath(pathStr: string): string {
  const clean = pathStr.replace(/\\/g, '/').split('#')[0].split('?')[0]
  return clean.split('/').filter(Boolean).pop() || pathStr
}

function inferKindFromExt(ext: string): PreviewFileKind {
  if (['md', 'mdx', 'markdown'].includes(ext)) return 'markdown'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'].includes(ext)) {
    return 'image'
  }
  if (ext === 'pdf') return 'pdf'
  return 'code'
}

export interface RightPanelState {
  open: boolean
  width: number
  isMaximized: boolean
  activeMode: RightPanelMode

  // Files & Preview Workspace
  tabs: PreviewTab[]
  activeTabId: string | null
  fileTreeOpen: boolean

  // Git
  gitStatus: GitStatusInfo | null
  gitLoading: boolean
  gitSelectedFile: string | null
  gitShowStaged: boolean

  // Ephemeral Side Inquiry Sessions (keyed by parent main sessionId, never stored in workspace/sidebar)
  sideSessionsByParent: Record<string, SessionDetail>
  sideQuotesByParent: Record<string, QuotedTextItem[]>
  sideFocusNonce: number

  // Browser
  browserUrl: string
  browserNavNonce: number

  // Layout Actions
  setOpen: (open: boolean) => void
  toggleOpen: () => void
  setWidth: (width: number) => void
  toggleMaximized: () => void
  setActiveMode: (mode: RightPanelMode) => void
  openMode: (mode: RightPanelMode) => void
  setFileTreeOpen: (open: boolean) => void
  toggleFileTree: () => void

  // File / Snippet / Media Preview Actions
  openFilePreview: (
    targetPath: string,
    opts?: { baseDir?: string; viewMode?: FileTabViewMode; forceReload?: boolean }
  ) => Promise<void>
  reloadTab: (tabId: string) => Promise<void>
  openCodeSnippet: (opts: {
    title?: string
    language?: string
    content: string
    kind?: 'code' | 'markdown'
  }) => void
  openImagePreview: (opts: { title: string; src: string; filePath?: string }) => void
  setActiveTab: (tabId: string) => void
  closeTab: (tabId: string) => void
  closeOtherTabs: (tabId: string) => void
  setTabViewMode: (tabId: string, viewMode: FileTabViewMode) => void

  // Git Actions
  refreshGitStatus: (cwd?: string) => Promise<void>
  setGitSelectedFile: (relativePath: string | null) => void
  setGitShowStaged: (staged: boolean) => void

  // Ephemeral Side Inquiry Actions
  hasSideSessionId: (sessionId: string) => boolean
  ensureSideSession: (parentSession: SessionDetail) => Promise<SessionDetail | undefined>
  resetSideSession: (parentSessionId: string) => Promise<void>
  setSideSessionModel: (parentSessionId: string, model: ModelInfo) => void
  setSideSessionThinking: (parentSessionId: string, level: ThinkingLevel) => void
  applySideDeltaBatch: (deltas: PendingDeltaItem[]) => void
  applySideBackendEvent: (event: AppEvent) => void
  sendMockSidePrompt: (
    parentSession: SessionDetail,
    text: string,
    attachments?: Attachment[]
  ) => Promise<void>
  quoteToSideChat: (
    text: string,
    opts?: { parentSessionId?: string; source?: string }
  ) => void
  removeSideQuote: (parentSessionId: string, quoteId: string) => void
  clearSideQuotes: (parentSessionId: string) => void

  // Browser Actions
  navigateBrowser: (url: string, openPanel?: boolean) => void
}

export const useRightPanelStore = create<RightPanelState>((set, get) => ({
  open: loadSavedOpen(),
  width: loadSavedWidth(),
  isMaximized: false,
  activeMode: 'files',

  tabs: [],
  activeTabId: null,
  fileTreeOpen: true,

  gitStatus: null,
  gitLoading: false,
  gitSelectedFile: null,
  gitShowStaged: false,

  sideSessionsByParent: {},
  sideQuotesByParent: {},
  sideFocusNonce: 0,

  browserUrl: 'http://localhost:5173',
  browserNavNonce: 0,

  setOpen: (open) => {
    saveOpen(open)
    set({ open })
  },

  toggleOpen: () => {
    const next = !get().open
    saveOpen(next)
    set({ open: next })
  },

  setWidth: (width) => {
    const clamped = Math.max(RIGHT_PANEL_MIN_WIDTH, Math.round(width))
    saveWidth(clamped)
    set({ width: clamped, isMaximized: false })
  },

  toggleMaximized: () => set((s) => ({ isMaximized: !s.isMaximized })),

  setActiveMode: (activeMode) => set({ activeMode }),

  openMode: (mode) => {
    saveOpen(true)
    set({ open: true, activeMode: mode })
  },

  setFileTreeOpen: (fileTreeOpen) => set({ fileTreeOpen }),
  toggleFileTree: () => set((s) => ({ fileTreeOpen: !s.fileTreeOpen })),

  openFilePreview: async (targetPath, opts) => {
    const cleanTarget = targetPath.trim()
    if (!cleanTarget) return
    const baseDir = opts?.baseDir
    const ext = inferExtFromPath(cleanTarget)
    const name = inferNameFromPath(cleanTarget)
    const guessedKind = inferKindFromExt(ext)
    const defaultViewMode: FileTabViewMode =
      opts?.viewMode ?? (guessedKind === 'markdown' ? 'preview' : 'source')

    const existing = get().tabs.find(
      (t) =>
        t.source === 'file' &&
        (t.filePath === cleanTarget ||
          (t.relativePath &&
            t.relativePath === cleanTarget.replace(/\\/g, '/')))
    )

    saveOpen(true)

    if (existing && !opts?.forceReload) {
      set((s) => ({
        open: true,
        activeMode: 'files',
        activeTabId: existing.id,
        tabs: opts?.viewMode
          ? s.tabs.map((t) =>
              t.id === existing.id ? { ...t, viewMode: opts.viewMode! } : t
            )
          : s.tabs
      }))
      return
    }

    const tabId = existing?.id ?? `file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const placeholder: PreviewTab = {
      id: tabId,
      source: 'file',
      title: name,
      filePath: cleanTarget,
      baseDir,
      ext,
      kind: guessedKind,
      loading: true,
      viewMode: defaultViewMode
    }

    set((s) => ({
      open: true,
      activeMode: 'files',
      activeTabId: tabId,
      tabs: existing
        ? s.tabs.map((t) => (t.id === tabId ? { ...t, loading: true, error: undefined, viewMode: opts?.viewMode ?? t.viewMode } : t))
        : [...s.tabs, placeholder]
    }))

    await get().reloadTab(tabId)
  },

  reloadTab: async (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId)
    if (!tab || tab.source !== 'file' || !tab.filePath) return

    const api = getDesktopAPI()
    if (!api) {
      // Browser preview fallback mock
      const ext = tab.ext || inferExtFromPath(tab.filePath)
      const isMd = ['md', 'mdx', 'markdown'].includes(ext)
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                loading: false,
                kind: isMd ? 'markdown' : 'code',
                content: isMd
                  ? `# ${t.title}\n\n当前为浏览器 Mock 预览模式，请在 Electron 桌面端打开以读取真实工作区文件。\n\n- 路径：\`${t.filePath}\``
                  : `// Browser mock preview for ${t.filePath}\n// Launch Electron desktop app to load real workspace files.\n`,
                relativePath: t.relativePath ?? t.title
              }
            : t
        )
      }))
      return
    }

    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId ? { ...t, loading: true, error: undefined } : t
      )
    }))

    try {
      const data: WorkspaceFileContent = await api.fs.readPreview(
        tab.filePath,
        tab.baseDir
      )
      set((s) => {
        // Deduplicate if resolved absolute path matches another already-open tab
        const duplicate = s.tabs.find(
          (t) => t.id !== tabId && t.source === 'file' && t.filePath === data.path
        )
        if (duplicate) {
          return {
            activeTabId: duplicate.id,
            tabs: s.tabs
              .filter((t) => t.id !== tabId)
              .map((t) =>
                t.id === duplicate.id
                  ? {
                      ...t,
                      title: data.name,
                      filePath: data.path,
                      relativePath: data.relativePath,
                      ext: data.ext,
                      kind: data.kind,
                      content: data.content,
                      dataUrl: data.dataUrl,
                      sizeBytes: data.sizeBytes,
                      truncated: data.truncated,
                      error: data.error,
                      loading: false,
                      viewMode: tab.viewMode
                    }
                  : t
              )
          }
        }

        return {
          tabs: s.tabs.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  title: data.name,
                  filePath: data.path,
                  relativePath: data.relativePath,
                  ext: data.ext,
                  kind: data.kind,
                  content: data.content,
                  dataUrl: data.dataUrl,
                  sizeBytes: data.sizeBytes,
                  truncated: data.truncated,
                  error: data.error,
                  loading: false,
                  viewMode:
                    t.viewMode === 'diff'
                      ? 'diff'
                      : data.kind === 'markdown'
                        ? 'preview'
                        : 'source'
                }
              : t
          )
        }
      })
    } catch (err) {
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                loading: false,
                error: err instanceof Error ? err.message : String(err)
              }
            : t
        )
      }))
    }
  },

  openCodeSnippet: ({ title, language, content, kind }) => {
    const lang = (language || 'text').toLowerCase()
    const resolvedKind: PreviewFileKind =
      kind ?? (lang === 'md' || lang === 'markdown' ? 'markdown' : 'code')
    const tabTitle =
      title ||
      (resolvedKind === 'markdown'
        ? 'Markdown 预览.md'
        : `代码片段.${lang === 'text' ? 'txt' : lang}`)

    const id = `snippet-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const tab: PreviewTab = {
      id,
      source: 'snippet',
      title: tabTitle,
      ext: lang,
      language: lang,
      kind: resolvedKind,
      content,
      sizeBytes: new Blob([content]).size,
      viewMode: resolvedKind === 'markdown' ? 'preview' : 'source'
    }
    saveOpen(true)
    set((s) => ({
      open: true,
      activeMode: 'files',
      activeTabId: id,
      tabs: [...s.tabs, tab]
    }))
  },

  openImagePreview: ({ title, src, filePath }) => {
    const existing = get().tabs.find(
      (t) =>
        (filePath && t.filePath === filePath) ||
        (t.source === 'image' && t.dataUrl === src)
    )
    saveOpen(true)
    if (existing) {
      set({ open: true, activeMode: 'files', activeTabId: existing.id })
      return
    }
    const id = `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const tab: PreviewTab = {
      id,
      source: 'image',
      title: title || '图片预览',
      filePath,
      ext: inferExtFromPath(title || filePath || 'png') || 'png',
      kind: 'image',
      dataUrl: src,
      viewMode: 'preview'
    }
    set((s) => ({
      open: true,
      activeMode: 'files',
      activeTabId: id,
      tabs: [...s.tabs, tab]
    }))
  },

  setActiveTab: (activeTabId) => set({ activeTabId, activeMode: 'files' }),

  closeTab: (tabId) =>
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.id === tabId)
      if (idx === -1) return s
      const nextTabs = s.tabs.filter((t) => t.id !== tabId)
      let nextActive = s.activeTabId
      if (s.activeTabId === tabId) {
        const fallback = nextTabs[idx] ?? nextTabs[idx - 1] ?? null
        nextActive = fallback ? fallback.id : null
      }
      return { tabs: nextTabs, activeTabId: nextActive }
    }),

  closeOtherTabs: (tabId) =>
    set((s) => ({
      tabs: s.tabs.filter((t) => t.id === tabId),
      activeTabId: tabId
    })),

  setTabViewMode: (tabId, viewMode) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, viewMode } : t))
    })),

  refreshGitStatus: async (cwd) => {
    const api = getDesktopAPI()
    if (!cwd || !api) {
      if (!api) {
        set({
          gitStatus: {
            isRepo: true,
            rootDir: cwd || '/workspace',
            branch: 'main',
            ahead: 0,
            behind: 0,
            detached: false,
            changes: []
          },
          gitLoading: false
        })
      }
      return
    }

    set({ gitLoading: true })
    try {
      const status = await api.git.status(cwd)
      set((s) => {
        const stillExists =
          s.gitSelectedFile &&
          status.changes.some((c) => c.relativePath === s.gitSelectedFile)
        return {
          gitStatus: status,
          gitLoading: false,
          gitSelectedFile: stillExists
            ? s.gitSelectedFile
            : status.changes[0]?.relativePath ?? null
        }
      })
    } catch {
      set({ gitLoading: false })
    }
  },

  setGitSelectedFile: (gitSelectedFile) => set({ gitSelectedFile }),
  setGitShowStaged: (gitShowStaged) => set({ gitShowStaged }),

  hasSideSessionId: (sessionId) => {
    const map = get().sideSessionsByParent
    for (const sess of Object.values(map)) {
      if (sess.id === sessionId) return true
    }
    return false
  },

  ensureSideSession: async (parentSession) => {
    const existing = get().sideSessionsByParent[parentSession.id]
    if (existing) return existing

    const appState = useAppStore.getState()
    const targetModel =
      parentSession.model ??
      appState.models.find((m) => m.isDefault) ??
      appState.models[0]

    const api = getDesktopAPI()
    if (api) {
      const matchedFullModel = targetModel
        ? appState.models.find(
            (m) =>
              m.id === targetModel.id &&
              (m.provider === targetModel.provider ||
                m.providerId === targetModel.provider)
          )
        : undefined
      try {
        const created = await api.session.create({
          workspaceId: '',
          cwd: parentSession.cwd,
          model: targetModel
            ? {
                provider: matchedFullModel?.providerId ?? targetModel.provider,
                id: targetModel.id
              }
            : undefined,
          thinkingLevel: parentSession.thinkingLevel,
          ephemeral: true,
          parentSessionId: parentSession.id
        })
        set((s) => ({
          sideSessionsByParent: {
            ...s.sideSessionsByParent,
            [parentSession.id]: created
          }
        }))
        return created
      } catch (err) {
        appState.pushToast(
          `初始化侧边询问失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
        return undefined
      }
    }

    const nowTs = Date.now()
    const mockSide: SessionDetail = {
      id: `side-mock-${parentSession.id}-${nowTs}`,
      workspaceId: '',
      cwd: parentSession.cwd,
      title: '侧边询问',
      status: 'idle',
      model: targetModel
        ? {
            provider: targetModel.provider,
            id: targetModel.id,
            name: targetModel.name
          }
        : undefined,
      thinkingLevel: parentSession.thinkingLevel,
      messageCount: 0,
      createdAt: nowTs,
      updatedAt: nowTs,
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        contextUsed: 0,
        contextWindow: 200000
      },
      messages: []
    }
    set((s) => ({
      sideSessionsByParent: {
        ...s.sideSessionsByParent,
        [parentSession.id]: mockSide
      }
    }))
    return mockSide
  },

  resetSideSession: async (parentSessionId) => {
    const existing = get().sideSessionsByParent[parentSessionId]
    if (!existing) return
    const api = getDesktopAPI()
    if (api) {
      await api.session.delete(existing.id).catch(() => {})
    }
    set((s) => {
      const next = { ...s.sideSessionsByParent }
      delete next[parentSessionId]
      return { sideSessionsByParent: next }
    })
  },

  setSideSessionModel: (parentSessionId, model) => {
    const existing = get().sideSessionsByParent[parentSessionId]
    if (!existing) return
    set((s) => ({
      sideSessionsByParent: {
        ...s.sideSessionsByParent,
        [parentSessionId]: {
          ...existing,
          model: { provider: model.provider, id: model.id, name: model.name }
        }
      }
    }))
    const api = getDesktopAPI()
    if (api) {
      void api.session
        .setModel(existing.id, model.providerId ?? model.provider, model.id)
        .catch(() => {})
    }
  },

  setSideSessionThinking: (parentSessionId, level) => {
    const existing = get().sideSessionsByParent[parentSessionId]
    if (!existing) return
    set((s) => ({
      sideSessionsByParent: {
        ...s.sideSessionsByParent,
        [parentSessionId]: {
          ...existing,
          thinkingLevel: level
        }
      }
    }))
    const api = getDesktopAPI()
    if (api) {
      void api.session.setThinking(existing.id, level).catch(() => {})
    }
  },

  applySideDeltaBatch: (deltas) => {
    if (deltas.length === 0) return
    set((s) => {
      const nextMap = { ...s.sideSessionsByParent }
      let changed = false

      const grouped = new Map<
        string,
        Map<string, Map<string, { blockType: 'thinking' | 'text'; text: string }>>
      >()
      for (const d of deltas) {
        let msgMap = grouped.get(d.sessionId)
        if (!msgMap) {
          msgMap = new Map()
          grouped.set(d.sessionId, msgMap)
        }
        let blkMap = msgMap.get(d.messageId)
        if (!blkMap) {
          blkMap = new Map()
          msgMap.set(d.messageId, blkMap)
        }
        const prev = blkMap.get(d.blockId)
        if (prev) prev.text += d.delta
        else blkMap.set(d.blockId, { blockType: d.blockType, text: d.delta })
      }

      for (const [parentId, sess] of Object.entries(nextMap)) {
        const msgMap = grouped.get(sess.id)
        if (!msgMap) continue
        changed = true
        const nextMessages = sess.messages.map((m) => {
          if (m.role !== 'assistant') return m
          const blkMap = msgMap.get(m.id)
          if (!blkMap) return m
          const existingIds = new Set(m.blocks.map((b) => b.blockId))
          const nextBlocks = m.blocks.map((b) => {
            const item = blkMap.get(b.blockId)
            if (!item) return b
            if (b.type === 'thinking' || b.type === 'text') {
              return { ...b, content: b.content + item.text }
            }
            return b
          })
          for (const [blockId, item] of blkMap.entries()) {
            if (!existingIds.has(blockId)) {
              nextBlocks.push({
                type: item.blockType,
                blockId,
                content: item.text,
                isStreaming: true
              })
            }
          }
          return { ...m, blocks: nextBlocks }
        })
        nextMap[parentId] = { ...sess, messages: nextMessages }
      }

      return changed ? { sideSessionsByParent: nextMap } : s
    })
  },

  applySideBackendEvent: (event) => {
    if (!('sessionId' in event) || !event.sessionId) return
    const targetSessionId = event.sessionId

    const updateSession = (
      updater: (sess: SessionDetail) => SessionDetail
    ) => {
      set((s) => {
        for (const [parentId, sess] of Object.entries(s.sideSessionsByParent)) {
          if (sess.id === targetSessionId) {
            return {
              sideSessionsByParent: {
                ...s.sideSessionsByParent,
                [parentId]: updater(sess)
              }
            }
          }
        }
        return s
      })
    }

    const updateAssistantBlock = (
      messageId: string,
      blockId: string,
      fn: (b: AssistantBlock) => AssistantBlock
    ) => {
      updateSession((sess) => ({
        ...sess,
        messages: sess.messages.map((m) => {
          if (m.role !== 'assistant' || m.id !== messageId) return m
          return {
            ...m,
            blocks: m.blocks.map((b) => (b.blockId === blockId ? fn(b) : b))
          }
        })
      }))
    }

    switch (event.type) {
      case 'session.status':
        updateSession((sess) => ({
          ...sess,
          status: event.status,
          statusText: event.statusText ?? sess.statusText
        }))
        break

      case 'session.queue':
        updateSession((sess) => ({
          ...sess,
          queuedMessages: event.queue
        }))
        break

      case 'session.backgroundTasks':
        updateSession((sess) => ({
          ...sess,
          backgroundTasks: event.tasks
        }))
        break

      case 'message.user':
        updateSession((sess) => ({
          ...sess,
          messages: [...sess.messages, event.message],
          messageCount: sess.messages.length + 1,
          updatedAt: Date.now()
        }))
        break

      case 'turn.start':
        updateSession((sess) => {
          if (sess.messages.some((m) => m.id === event.messageId)) return sess
          const msg: AssistantMessage = {
            id: event.messageId,
            role: 'assistant',
            model: event.model ?? sess.model,
            blocks: [],
            createdAt: Date.now()
          }
          return {
            ...sess,
            messages: [...sess.messages, msg],
            messageCount: sess.messages.length + 1,
            updatedAt: Date.now()
          }
        })
        break

      case 'turn.end':
        updateSession((sess) => {
          const nextMessages = sess.messages.flatMap((m) => {
            if (m.role !== 'assistant' || m.id !== event.messageId) return [m]
            if (m.blocks.length === 0) return []
            return [
              {
                ...m,
                completedAt: Date.now(),
                blocks: m.blocks.map((b) => {
                  if (b.type === 'thinking' || b.type === 'text') {
                    return { ...b, isStreaming: false }
                  }
                  if (b.type === 'tool_call' && b.status === 'running') {
                    return { ...b, status: 'aborted' as const, endedAt: Date.now() }
                  }
                  return b
                })
              }
            ]
          })
          return {
            ...sess,
            updatedAt: Date.now(),
            messages: nextMessages,
            messageCount: nextMessages.length
          }
        })
        break

      case 'assistant.block.start':
        updateSession((sess) => ({
          ...sess,
          messages: sess.messages.map((m) => {
            if (m.role !== 'assistant' || m.id !== event.messageId) return m
            return {
              ...m,
              blocks: [
                ...m.blocks,
                {
                  type: event.blockType,
                  blockId: event.blockId,
                  content: '',
                  isStreaming: true
                }
              ]
            }
          })
        }))
        break

      case 'assistant.block.end':
        updateAssistantBlock(event.messageId, event.blockId, (b) => {
          if (b.type === 'thinking') {
            return { ...b, isStreaming: false, durationMs: event.durationMs ?? b.durationMs }
          }
          if (b.type === 'text') {
            return { ...b, isStreaming: false }
          }
          return b
        })
        break

      case 'tool.start':
        updateSession((sess) => ({
          ...sess,
          messages: sess.messages.map((m) => {
            if (m.role !== 'assistant' || m.id !== event.messageId) return m
            return {
              ...m,
              blocks: [
                ...m.blocks,
                {
                  type: 'tool_call',
                  blockId: event.blockId,
                  toolCallId: event.toolCallId,
                  toolName: event.toolName,
                  args: event.args,
                  status: 'running',
                  partialOutput: '',
                  startedAt: event.timestamp
                }
              ]
            }
          })
        }))
        break

      case 'tool.update':
        updateAssistantBlock(event.messageId, event.blockId, (b) => {
          if (b.type !== 'tool_call') return b
          return {
            ...b,
            partialOutput:
              event.mode === 'append'
                ? `${b.partialOutput ?? ''}${event.partialOutput}`
                : event.partialOutput
          }
        })
        break

      case 'tool.end':
        updateAssistantBlock(event.messageId, event.blockId, (b) => {
          if (b.type !== 'tool_call') return b
          return {
            ...b,
            status: event.status,
            result: event.result,
            resultText: event.resultText,
            isError: event.isError,
            meta: event.meta,
            endedAt: event.timestamp
          }
        })
        break

      case 'session.usage':
        updateSession((sess) => ({
          ...sess,
          usage: { ...sess.usage, ...event.usage }
        }))
        break

      case 'session.error':
        updateSession((sess) => {
          const last = sess.messages[sess.messages.length - 1]
          if (last && last.role === 'assistant' && !last.completedAt) {
            return {
              ...sess,
              messages: sess.messages.map((m) =>
                m.id === last.id && m.role === 'assistant'
                  ? {
                      ...m,
                      blocks: [
                        ...m.blocks,
                        {
                          type: 'error',
                          blockId: `blk-err-${event.timestamp}`,
                          message: event.message,
                          code: event.code
                        }
                      ]
                    }
                  : m
              )
            }
          }
          const notice: SystemNoticeMessage = {
            id: `msg-sys-err-${event.timestamp}`,
            role: 'system',
            kind: 'warning',
            content: event.message,
            createdAt: event.timestamp
          }
          return { ...sess, messages: [...sess.messages, notice] }
        })
        break

      default:
        break
    }
  },

  sendMockSidePrompt: async (parentSession, text, attachments) => {
    const side = await get().ensureSideSession(parentSession)
    if (!side) return
    const nowTs = Date.now()
    const userMsg: ChatMessage = {
      id: `side-u-${nowTs}`,
      role: 'user',
      content: text,
      attachments: attachments?.length ? attachments : undefined,
      createdAt: nowTs
    }
    const asstMsg: AssistantMessage = {
      id: `side-a-${nowTs + 1}`,
      role: 'assistant',
      model: side.model,
      createdAt: nowTs + 1,
      completedAt: nowTs + 600,
      blocks: [
        {
          type: 'text',
          blockId: `side-blk-${nowTs}`,
          isStreaming: false,
          content: `（Mock 侧边询问回复）我已读取主会话 **「${parentSession.title}」** 的全部 **${parentSession.messages.length}** 条上下文记录。\n\n针对你的侧边问题「${text}」：在 Electron 桌面端接入模型后，我会结合主会话的完整历史与工具输出直接为你解答，且本对话不会保存到左侧项目会话列表中。`
        }
      ]
    }
    set((s) => {
      const current = s.sideSessionsByParent[parentSession.id] ?? side
      return {
        sideSessionsByParent: {
          ...s.sideSessionsByParent,
          [parentSession.id]: {
            ...current,
            messages: [...current.messages, userMsg, asstMsg],
            messageCount: current.messages.length + 2,
            updatedAt: Date.now()
          }
        }
      }
    })
  },

  quoteToSideChat: (text, opts) => {
    const clean = text.trim()
    if (!clean) return
    const parentId =
      opts?.parentSessionId || useAppStore.getState().activeSessionId || '__default__'
    saveOpen(true)
    set((s) => {
      const existing = s.sideQuotesByParent[parentId] ?? []
      if (existing.some((q) => q.text === clean)) {
        return {
          open: true,
          activeMode: 'side-chat',
          sideFocusNonce: s.sideFocusNonce + 1
        }
      }
      const nextItem: QuotedTextItem = {
        id: `squote-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        text: clean,
        source: opts?.source
      }
      return {
        open: true,
        activeMode: 'side-chat',
        sideQuotesByParent: {
          ...s.sideQuotesByParent,
          [parentId]: [...existing, nextItem]
        },
        sideFocusNonce: s.sideFocusNonce + 1
      }
    })
  },

  removeSideQuote: (parentSessionId, quoteId) =>
    set((s) => {
      const existing = s.sideQuotesByParent[parentSessionId]
      if (!existing) return s
      const next = existing.filter((q) => q.id !== quoteId)
      const nextMap = { ...s.sideQuotesByParent }
      if (next.length === 0) {
        delete nextMap[parentSessionId]
      } else {
        nextMap[parentSessionId] = next
      }
      return { sideQuotesByParent: nextMap }
    }),

  clearSideQuotes: (parentSessionId) =>
    set((s) => {
      if (!s.sideQuotesByParent[parentSessionId]) return s
      const nextMap = { ...s.sideQuotesByParent }
      delete nextMap[parentSessionId]
      return { sideQuotesByParent: nextMap }
    }),

  navigateBrowser: (url, openPanel = true) => {
    const trimmed = url.trim()
    if (!trimmed) return
    let normalized = trimmed
    if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(normalized)) {
      if (
        normalized.startsWith('localhost') ||
        normalized.startsWith('127.0.0.1') ||
        /^\d+\.\d+\.\d+\.\d+/.test(normalized)
      ) {
        normalized = `http://${normalized}`
      } else {
        normalized = `https://${normalized}`
      }
    }
    if (openPanel) saveOpen(true)
    set((s) => ({
      open: openPanel ? true : s.open,
      activeMode: openPanel ? 'browser' : s.activeMode,
      browserUrl: normalized,
      browserNavNonce: s.browserNavNonce + 1
    }))
  }
}))
