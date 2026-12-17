import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionSource } from '../shared/models'
import type {
  AppToolDefinition,
  PluginManifest,
  PluginStorage,
  WorkerPlugin,
  WorkerPluginContext,
  WorkerPluginHostAPI
} from '../shared/plugin-types'
import type { AppEvent, GlobalEventPayload } from '../shared/protocol'
import { createPiBotWorkerPlugin } from './plugins/pi-bot'
import { createPiBrowserControlWorkerPlugin } from './plugins/pi-browser-control'
import { createPiImWorkerPlugin } from './plugins/pi-im'
import { createPiImageGenWorkerPlugin } from './plugins/pi-image-gen'
import { createPiMemoryWorkerPlugin } from './plugins/pi-memory'
import { createPiSubagentWorkerPlugin } from './plugins/pi-subagent'
import { createPiWebSearchWorkerPlugin } from './plugins/pi-web-search'
import { createPiWithoutTunWorkerPlugin } from './plugins/pi-without-tun'
import type { WorkerStateStore } from './state-store'

interface ChecklistItem {
  id: string
  title: string
  done: boolean
  tag?: string
}

function createJsonPluginStorage(pluginsDir: string, pluginId: string): PluginStorage {
  const filePath = join(pluginsDir, pluginId, 'storage.json')

  const loadAll = (): Record<string, unknown> => {
    try {
      if (!existsSync(filePath)) return {}
      return JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, unknown>
    } catch {
      return {}
    }
  }

  const saveAll = (data: Record<string, unknown>): void => {
    mkdirSync(join(pluginsDir, pluginId), { recursive: true })
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf-8')
    renameSync(tmp, filePath)
  }

  return {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      const all = loadAll()
      return all[key] as T | undefined
    },
    async set<T = unknown>(key: string, value: T): Promise<void> {
      const all = loadAll()
      all[key] = value
      saveAll(all)
    },
    async delete(key: string): Promise<void> {
      const all = loadAll()
      delete all[key]
      saveAll(all)
    }
  }
}

function createDemoChecklistWorkerPlugin(
  getContext: () => WorkerPluginContext
): WorkerPlugin {
  return {
    manifest: {
      id: 'demo-checklist',
      name: '任务清单 (Checklist)',
      version: '0.1.0',
      description:
        '官方示范双端插件：展示自定义工具卡片渲染、/checklist 斜杠命令与独立设置页签。',
      author: 'Pi-App Demo',
      defaultEnabled: true
    },
    tools: [
      {
        name: 'checklist_update',
        label: 'Checklist 任务同步',
        description: '更新或同步任务清单条目到用户的 Pi Desktop Checklist 面板中。',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['sync', 'add', 'toggle'],
              description: '操作类型：sync 批量同步、add 新增单条、toggle 切换完成状态'
            },
            items: {
              type: 'array',
              description: '待同步的任务列表',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string', description: '任务标题' },
                  done: { type: 'boolean', description: '是否已完成' },
                  tag: { type: 'string', description: '可选标签' }
                },
                required: ['title']
              }
            }
          },
          required: ['action']
        },
        async execute(args, ctx) {
          const pluginCtx = getContext()
          const current = (await pluginCtx.storage.get<ChecklistItem[]>('items')) ?? []
          const incoming = Array.isArray(args.items)
            ? (args.items as Array<{ title?: string; done?: boolean; tag?: string }>)
            : []

          const next = [...current]
          for (const item of incoming) {
            const title = String(item.title ?? '').trim()
            if (!title) continue
            const existing = next.find((x) => x.title === title)
            if (existing) {
              if (typeof item.done === 'boolean') existing.done = item.done
              if (item.tag) existing.tag = item.tag
            } else {
              next.push({
                id: `chk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                title,
                done: Boolean(item.done),
                tag: item.tag
              })
            }
          }

          await pluginCtx.storage.set('items', next)
          pluginCtx.emit('items_updated', { items: next }, ctx.sessionId)

          return {
            content: `Synced ${incoming.length} checklist items (total ${next.length}).`,
            details: { count: next.length, items: next }
          }
        }
      }
    ],
    actions: {
      async getItems(_payload, ctx) {
        return (await ctx.storage.get<ChecklistItem[]>('items')) ?? []
      },
      async addItem(payload, ctx) {
        const input = (payload ?? {}) as { title?: string; tag?: string }
        const title = String(input.title ?? '').trim()
        if (!title) return []
        const current = (await ctx.storage.get<ChecklistItem[]>('items')) ?? []
        const next: ChecklistItem[] = [
          {
            id: `chk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            title,
            done: false,
            tag: input.tag
          },
          ...current
        ]
        await ctx.storage.set('items', next)
        ctx.emit('items_updated', { items: next })
        return next
      }
    }
  }
}

const BUILTIN_PLACEHOLDER_MANIFESTS: PluginManifest[] = [
  {
    id: 'git-diff-lens',
    name: 'Git Diff 增强视图',
    version: '0.2.0',
    description: '为 edit / write 工具调用提供并排差异高亮与一键定位。',
    author: 'Pi-App Core',
    defaultEnabled: true
  },
  {
    id: 'prompt-snippets',
    name: '常用指令片段库',
    version: '0.1.0',
    description: '管理团队与个人复用的斜杠提示词模板。',
    author: 'Community',
    defaultEnabled: false
  }
]

export class WorkerPluginHost {
  private plugins = new Map<string, WorkerPlugin>()
  private contexts = new Map<string, WorkerPluginContext>()
  private activatedIds = new Set<string>()

  constructor(
    private readonly pluginsDir: string,
    private readonly stateStore: WorkerStateStore,
    private readonly emitGlobal: (event: GlobalEventPayload) => void,
    private readonly getSessionCwd: (sessionId: string) => string | undefined,
    private readonly getHost: () => WorkerPluginHostAPI
  ) {
    this.registerBuiltins()
  }

  private registerBuiltins(): void {
    const piBotPlugin = createPiBotWorkerPlugin()
    this.plugins.set(piBotPlugin.manifest.id, piBotPlugin)
    this.contexts.set(piBotPlugin.manifest.id, this.buildContext(piBotPlugin.manifest.id))

    const piSubagentPlugin = createPiSubagentWorkerPlugin()
    this.plugins.set(piSubagentPlugin.manifest.id, piSubagentPlugin)
    this.contexts.set(
      piSubagentPlugin.manifest.id,
      this.buildContext(piSubagentPlugin.manifest.id)
    )

    const piImPlugin = createPiImWorkerPlugin()
    this.plugins.set(piImPlugin.manifest.id, piImPlugin)
    this.contexts.set(piImPlugin.manifest.id, this.buildContext(piImPlugin.manifest.id))

    const piMemoryPlugin = createPiMemoryWorkerPlugin()
    this.plugins.set(piMemoryPlugin.manifest.id, piMemoryPlugin)
    this.contexts.set(
      piMemoryPlugin.manifest.id,
      this.buildContext(piMemoryPlugin.manifest.id)
    )

    const piImageGenPlugin = createPiImageGenWorkerPlugin()
    this.plugins.set(piImageGenPlugin.manifest.id, piImageGenPlugin)
    this.contexts.set(
      piImageGenPlugin.manifest.id,
      this.buildContext(piImageGenPlugin.manifest.id)
    )

    const piWebSearchPlugin = createPiWebSearchWorkerPlugin()
    this.plugins.set(piWebSearchPlugin.manifest.id, piWebSearchPlugin)
    this.contexts.set(
      piWebSearchPlugin.manifest.id,
      this.buildContext(piWebSearchPlugin.manifest.id)
    )

    const piWithoutTunPlugin = createPiWithoutTunWorkerPlugin()
    this.plugins.set(piWithoutTunPlugin.manifest.id, piWithoutTunPlugin)
    this.contexts.set(
      piWithoutTunPlugin.manifest.id,
      this.buildContext(piWithoutTunPlugin.manifest.id)
    )

    const piBrowserControlPlugin = createPiBrowserControlWorkerPlugin()
    this.plugins.set(piBrowserControlPlugin.manifest.id, piBrowserControlPlugin)
    this.contexts.set(
      piBrowserControlPlugin.manifest.id,
      this.buildContext(piBrowserControlPlugin.manifest.id)
    )

    const checklistCtx = this.buildContext('demo-checklist')
    const checklistPlugin = createDemoChecklistWorkerPlugin(() => checklistCtx)
    this.plugins.set(checklistPlugin.manifest.id, checklistPlugin)
    this.contexts.set(checklistPlugin.manifest.id, checklistCtx)

    for (const manifest of BUILTIN_PLACEHOLDER_MANIFESTS) {
      this.plugins.set(manifest.id, { manifest })
      this.contexts.set(manifest.id, this.buildContext(manifest.id))
    }
  }

  private buildContext(pluginId: string): WorkerPluginContext {
    const getHost = this.getHost
    return {
      pluginId,
      pluginDataDir: join(this.pluginsDir, pluginId),
      storage: createJsonPluginStorage(this.pluginsDir, pluginId),
      emit: (event, payload, sessionId) => {
        this.emitGlobal({
          type: 'plugin.event',
          pluginId,
          event,
          payload,
          sessionId
        })
      },
      getSessionCwd: this.getSessionCwd,
      get host(): WorkerPluginHostAPI {
        return getHost()
      }
    }
  }

  private isPluginEnabled(pluginId: string): boolean {
    const plugin = this.plugins.get(pluginId)
    if (!plugin) return false
    const settings = this.stateStore.getSettings()
    const deleted = new Set(settings.deletedPlugins ?? [])
    if (deleted.has(pluginId)) return false
    return settings.enabledPlugins[pluginId] ?? plugin.manifest.defaultEnabled ?? false
  }

  async activateEnabledPlugins(): Promise<void> {
    for (const [id, plugin] of this.plugins.entries()) {
      if (!this.isPluginEnabled(id)) continue
      if (this.activatedIds.has(id)) continue
      const ctx = this.contexts.get(id)
      if (!ctx) continue
      try {
        await plugin.onActivate?.(ctx)
        this.activatedIds.add(id)
      } catch (err) {
        console.error(`[plugin-host] Failed to activate plugin "${id}":`, err)
      }
    }
  }

  async deactivateAll(): Promise<void> {
    for (const id of Array.from(this.activatedIds)) {
      const plugin = this.plugins.get(id)
      this.activatedIds.delete(id)
      try {
        await plugin?.onDeactivate?.()
      } catch (err) {
        console.error(`[plugin-host] Failed to deactivate plugin "${id}":`, err)
      }
    }
  }

  dispatchEvent(event: AppEvent): void {
    for (const [id, plugin] of this.plugins.entries()) {
      if (!plugin.onEvent) continue
      if (!this.isPluginEnabled(id)) continue
      const ctx = this.contexts.get(id)
      if (!ctx) continue
      void Promise.resolve(plugin.onEvent(event, ctx)).catch((err) => {
        console.error(`[plugin-host] Plugin "${id}" onEvent error:`, err)
      })
    }
  }

  list(): Array<PluginManifest & { enabled: boolean }> {
    const settings = this.stateStore.getSettings()
    const deleted = new Set(settings.deletedPlugins ?? [])
    const result: Array<PluginManifest & { enabled: boolean }> = []
    for (const plugin of this.plugins.values()) {
      if (deleted.has(plugin.manifest.id)) continue
      const enabled =
        settings.enabledPlugins[plugin.manifest.id] ??
        plugin.manifest.defaultEnabled ??
        false
      result.push({
        ...plugin.manifest,
        enabled
      })
    }
    return result
  }

  async setEnabled(pluginId: string, enabled: boolean): Promise<void> {
    const settings = this.stateStore.getSettings()
    this.stateStore.updateSettings({
      enabledPlugins: {
        ...settings.enabledPlugins,
        [pluginId]: enabled
      }
    })
    const plugin = this.plugins.get(pluginId)
    const ctx = this.contexts.get(pluginId)
    if (plugin && ctx) {
      if (enabled) {
        if (!this.activatedIds.has(pluginId)) {
          await plugin.onActivate?.(ctx)
          this.activatedIds.add(pluginId)
        }
      } else {
        if (this.activatedIds.has(pluginId)) {
          this.activatedIds.delete(pluginId)
          await plugin.onDeactivate?.()
        }
      }
    }
  }

  async delete(pluginId: string): Promise<void> {
    const settings = this.stateStore.getSettings()
    const deleted = new Set(settings.deletedPlugins ?? [])
    deleted.add(pluginId)
    this.stateStore.updateSettings({
      enabledPlugins: {
        ...settings.enabledPlugins,
        [pluginId]: false
      },
      deletedPlugins: Array.from(deleted)
    })
    const plugin = this.plugins.get(pluginId)
    if (this.activatedIds.has(pluginId)) {
      this.activatedIds.delete(pluginId)
      await plugin?.onDeactivate?.()
    }
  }

  async invoke(pluginId: string, action: string, payload?: unknown): Promise<unknown> {
    const plugin = this.plugins.get(pluginId)
    const ctx = this.contexts.get(pluginId)
    if (!plugin || !ctx) {
      throw new Error(`未找到插件：${pluginId}`)
    }
    const handler = plugin.actions?.[action]
    if (!handler) {
      throw new Error(`插件 ${pluginId} 未提供动作：${action}`)
    }
    return handler(payload, ctx)
  }

  getActiveTools(meta?: {
    sessionId: string
    workspaceId?: string
    source?: SessionSource
    isSubagent?: boolean
    isEphemeral?: boolean
  }): AppToolDefinition[] {
    const settings = this.stateStore.getSettings()
    const deleted = new Set(settings.deletedPlugins ?? [])
    const tools: AppToolDefinition[] = []
    for (const plugin of this.plugins.values()) {
      if (deleted.has(plugin.manifest.id)) continue
      const enabled =
        settings.enabledPlugins[plugin.manifest.id] ??
        plugin.manifest.defaultEnabled ??
        false
      if (!enabled) continue
      if (plugin.tools?.length) {
        for (const tool of plugin.tools) {
          if (tool.scope === 'feishu' && meta?.source !== 'feishu') continue
          if (tool.scope === 'pi-bot' && meta?.source !== 'pi-bot') continue
          if (
            meta?.source === 'pi-bot' &&
            tool.scope !== 'pi-bot' &&
            tool.scope !== 'all'
          ) {
            continue
          }
          if (tool.scope === 'non_bot' && meta?.source === 'pi-bot') continue
          if (
            tool.scope === 'main_only_non_bot' &&
            (meta?.source === 'pi-bot' || meta?.isSubagent || meta?.isEphemeral)
          ) {
            continue
          }
          if (tool.scope === 'main_only' && meta?.isSubagent) continue
          if (tool.matchSession && meta && !tool.matchSession(meta)) continue
          tools.push(tool)
        }
      }
    }
    return tools
  }

  getSystemPromptSections(
    cwd: string,
    meta?: {
      sessionId: string
      workspaceId?: string
      source?: SessionSource
      isSubagent?: boolean
      isEphemeral?: boolean
    }
  ): string[] {
    const settings = this.stateStore.getSettings()
    const deleted = new Set(settings.deletedPlugins ?? [])
    const sections: string[] = []
    for (const plugin of this.plugins.values()) {
      if (deleted.has(plugin.manifest.id)) continue
      const enabled =
        settings.enabledPlugins[plugin.manifest.id] ??
        plugin.manifest.defaultEnabled ??
        false
      if (!enabled) continue
      const section = plugin.systemPromptSection?.(cwd, meta)
      if (section) sections.push(section)
    }
    return sections
  }
}
