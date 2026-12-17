import type { ComponentType } from 'react'
import type {
  PluginMainViewDefinition,
  PluginPanelDefinition,
  RendererPlugin,
  RendererPluginContext,
  SlashCommandDefinition,
  ToolCardProps
} from '@/types/plugin'
import { demoChecklistPlugin } from './_demo-checklist'
import { piBotPlugin } from './pi-bot'
import { piBrowserControlPlugin } from './pi-browser-control'
import { piImPlugin } from './pi-im'
import { piImageGenPlugin } from './pi-image-gen'
import { piMemoryPlugin } from './pi-memory'
import { piSubagentPlugin } from './pi-subagent'
import { piWebSearchPlugin } from './pi-web-search'
import { piWithoutTunPlugin } from './pi-without-tun'

const gitDiffLensPlugin: RendererPlugin = {
  manifest: {
    id: 'git-diff-lens',
    name: 'Git Diff 增强视图',
    version: '0.2.0',
    description: '为 edit / write 工具调用提供并排差异高亮与一键定位（MVP 占位插件）。',
    author: 'Pi-App Core',
    defaultEnabled: true
  }
}

const promptSnippetsPlugin: RendererPlugin = {
  manifest: {
    id: 'prompt-snippets',
    name: '常用指令片段库',
    version: '0.1.0',
    description: '管理团队与个人复用的斜杠提示词模板（MVP 占位插件）。',
    author: 'Community',
    defaultEnabled: false
  },
  slashCommands: [
    {
      name: 'review',
      description: '插入标准代码审查提示词模板',
      usage: '/review [文件路径]',
      source: 'plugin',
      pluginName: '指令片段库',
      run: (args, ctx) => {
        const target = args.trim() || '当前变更文件'
        ctx.insertPrompt(
          `请对 ${target} 进行深度 Code Review，重点排查：1）边界条件与空值安全；2）性能与重渲染；3）类型契约一致性。`,
          false
        )
        ctx.notify('已插入 Code Review 模板到输入框', 'info')
      }
    }
  ]
}

export const ALL_PLUGINS: RendererPlugin[] = [
  piBotPlugin,
  piMemoryPlugin,
  piSubagentPlugin,
  piImPlugin,
  piImageGenPlugin,
  piWebSearchPlugin,
  piWithoutTunPlugin,
  piBrowserControlPlugin,
  demoChecklistPlugin,
  gitDiffLensPlugin,
  promptSnippetsPlugin
]

export function isPluginEnabled(
  pluginId: string,
  enabledMap: Record<string, boolean>,
  deletedPlugins?: string[]
): boolean {
  if (deletedPlugins?.includes(pluginId)) return false
  const plugin = ALL_PLUGINS.find((p) => p.manifest.id === pluginId)
  if (!plugin) return false
  return enabledMap[pluginId] ?? plugin.manifest.defaultEnabled ?? false
}

export function getEnabledPlugins(
  enabledMap: Record<string, boolean>,
  deletedPlugins?: string[]
): RendererPlugin[] {
  const deleted = new Set(deletedPlugins ?? [])
  return ALL_PLUGINS.filter(
    (p) =>
      !deleted.has(p.manifest.id) &&
      (enabledMap[p.manifest.id] ?? p.manifest.defaultEnabled ?? false)
  )
}

export function getMainViews(
  enabledMap: Record<string, boolean>,
  deletedPlugins?: string[]
): Array<PluginMainViewDefinition & { pluginId: string }> {
  const views: Array<PluginMainViewDefinition & { pluginId: string }> = []
  for (const plugin of getEnabledPlugins(enabledMap, deletedPlugins)) {
    for (const view of plugin.mainViews ?? []) {
      views.push({ ...view, pluginId: plugin.manifest.id })
    }
  }
  return views
}

export function getSidebarTopSlots(
  enabledMap: Record<string, boolean>,
  deletedPlugins?: string[]
): Array<{
  pluginId: string
  component: ComponentType<{ ctx: RendererPluginContext }>
}> {
  const slots: Array<{
    pluginId: string
    component: ComponentType<{ ctx: RendererPluginContext }>
  }> = []
  for (const plugin of getEnabledPlugins(enabledMap, deletedPlugins)) {
    if (plugin.sidebarTopSlot) {
      slots.push({
        pluginId: plugin.manifest.id,
        component: plugin.sidebarTopSlot
      })
    }
  }
  return slots
}

export function getToolRenderer(
  toolName: string,
  enabledMap: Record<string, boolean>,
  deletedPlugins?: string[]
): { renderer: ComponentType<ToolCardProps>; pluginId: string } | null {
  for (const plugin of getEnabledPlugins(enabledMap, deletedPlugins)) {
    const comp = plugin.toolRenderers?.[toolName]
    if (comp) {
      return { renderer: comp, pluginId: plugin.manifest.id }
    }
  }
  return null
}

export function getRightPanels(
  enabledMap: Record<string, boolean>,
  deletedPlugins?: string[]
): Array<PluginPanelDefinition & { pluginId: string }> {
  const panels: Array<PluginPanelDefinition & { pluginId: string }> = []
  for (const plugin of getEnabledPlugins(enabledMap, deletedPlugins)) {
    for (const panel of plugin.panels ?? []) {
      if (panel.position === 'right') {
        panels.push({ ...panel, pluginId: plugin.manifest.id })
      }
    }
  }
  return panels
}

export function getPluginSlashCommands(
  enabledMap: Record<string, boolean>,
  deletedPlugins?: string[]
): Array<SlashCommandDefinition & { pluginId: string }> {
  const cmds: Array<SlashCommandDefinition & { pluginId: string }> = []
  for (const plugin of getEnabledPlugins(enabledMap, deletedPlugins)) {
    for (const cmd of plugin.slashCommands ?? []) {
      cmds.push({ ...cmd, pluginId: plugin.manifest.id })
    }
  }
  return cmds
}
