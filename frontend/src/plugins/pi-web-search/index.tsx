import { Globe } from 'lucide-react'
import type { RendererPlugin } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import { WebSearchSettingsTab } from './WebSearchSettingsTab'
import { WebSearchToolCard } from './WebSearchToolCard'

export const piWebSearchPlugin: RendererPlugin = {
  manifest: {
    id: 'pi-web-search',
    name: '联网搜索 (pi-web-search)',
    version: '0.1.0',
    description:
      '支持配置多个搜索 API 并通过拖拽排定优先级与故障自动切换，启用后在设置中显示配置页并向 Pi 暴露 web_search 工具。',
    author: 'Pi-App',
    defaultEnabled: true
  },
  toolRenderers: {
    web_search: WebSearchToolCard
  },
  slashCommands: [
    {
      name: 'web-search',
      description: '打开联网搜索多 API 优先级配置设置',
      usage: '/web-search',
      source: 'plugin',
      pluginName: '联网搜索',
      run: () => {
        useAppStore.getState().setSettingsOpen(true, 'plugin:pi-web-search')
      }
    }
  ],
  settingsTab: WebSearchSettingsTab,
  settingsTabLabel: '联网搜索',
  settingsTabIcon: Globe
}
