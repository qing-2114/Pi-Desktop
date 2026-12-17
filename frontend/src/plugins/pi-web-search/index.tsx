import { Globe } from 'lucide-react'
import type { RendererPlugin } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import { WebFetchToolCard } from './WebFetchToolCard'
import { WebSearchSettingsTab } from './WebSearchSettingsTab'
import { WebSearchToolCard } from './WebSearchToolCard'

export const piWebSearchPlugin: RendererPlugin = {
  manifest: {
    id: 'pi-web-search',
    name: '联网搜索与正文抓取 (pi-web-search)',
    version: '0.2.0',
    description:
      '支持零配置 Exa MCP、多搜索 API 优先级拖拽与自动降级、声明式自定义 HTTP/MCP 适配及网页/GitHub/PDF 正文抓取（web_search + fetch_content）。',
    author: 'Pi-App',
    defaultEnabled: true
  },
  toolRenderers: {
    web_search: WebSearchToolCard,
    fetch_content: WebFetchToolCard
  },
  slashCommands: [
    {
      name: 'web-search',
      description: '打开联网搜索与正文抓取设置',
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
