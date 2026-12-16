import type { ComponentType } from 'react'
import type { ToolCallBlock } from './models'

export interface PluginManifest {
  id: string
  name: string
  version: string
  description: string
  author?: string
  defaultEnabled?: boolean
}

export interface RendererPluginContext {
  pluginId: string
  activeSessionId: string | null
  activeWorkspacePath: string | null
  invoke?: <TResult = unknown>(action: string, payload?: unknown) => Promise<TResult>
  onEvent?: (
    event: string,
    handler: (payload: unknown, sessionId?: string) => void
  ) => () => void
  notify(message: string, level?: 'info' | 'success' | 'warning' | 'error', title?: string): void
  openPanel(panelId: string): void
  insertPrompt(text: string, autoSubmit?: boolean): void
  setActiveMainView?: (viewId: string | null) => void
}

export interface ToolCardProps {
  block: ToolCallBlock
  sessionId: string
  cwd: string
  pluginCtx?: RendererPluginContext
}

export interface PluginPanelProps {
  ctx: RendererPluginContext
}

export interface PluginPanelDefinition {
  id: string
  title: string
  icon: string
  position: 'right' | 'left'
  component: ComponentType<PluginPanelProps>
}

export interface SlashCommandDefinition {
  name: string
  description: string
  usage?: string
  argumentHint?: string
  source?: 'builtin' | 'plugin' | 'extension' | 'prompt' | 'skill'
  pluginName?: string
  run(args: string, ctx: RendererPluginContext): void | Promise<void>
}

export interface PluginMainViewDefinition {
  id: string
  label: string
  icon: ComponentType<{ className?: string }>
  useBadgeCount?: () => number
  component: ComponentType<{ ctx: RendererPluginContext }>
}

export interface RendererPlugin {
  manifest: PluginManifest
  toolRenderers?: Record<string, ComponentType<ToolCardProps>>
  panels?: PluginPanelDefinition[]
  mainViews?: PluginMainViewDefinition[]
  slashCommands?: SlashCommandDefinition[]
  sidebarTopSlot?: ComponentType<{ ctx: RendererPluginContext }>
  settingsTab?: ComponentType<{ ctx: RendererPluginContext }>
  settingsTabLabel?: string
  settingsTabIcon?: ComponentType<{ className?: string }>
}
