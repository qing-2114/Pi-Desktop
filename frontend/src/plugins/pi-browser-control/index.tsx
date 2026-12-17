import { Globe } from 'lucide-react'
import type { RendererPlugin } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import { BrowserControlSettingsTab } from './BrowserControlSettingsTab'
import { BrowserControlToolCard } from './BrowserControlToolCard'

export const piBrowserControlPlugin: RendererPlugin = {
  manifest: {
    id: 'pi-browser-control',
    name: '浏览器控制 (pi-browser-control)',
    version: '0.1.0',
    description:
      '基于 chrome.debugger 伴侣扩展与原生 CDP 协议，统一控制 Google Chrome、Microsoft Edge（完整接管已登录会话与全部标签页）以及软件内置浏览器。',
    author: 'Pi-App',
    defaultEnabled: true
  },
  toolRenderers: {
    browser_status: BrowserControlToolCard,
    browser_tabs: BrowserControlToolCard,
    browser_navigate: BrowserControlToolCard,
    browser_snapshot: BrowserControlToolCard,
    browser_interact: BrowserControlToolCard,
    browser_screenshot: BrowserControlToolCard,
    browser_evaluate: BrowserControlToolCard,
    browser_inspect: BrowserControlToolCard
  },
  slashCommands: [
    {
      name: 'browser',
      description: '打开浏览器控制（Chrome / Edge / 内置浏览器）连接设置',
      usage: '/browser',
      source: 'plugin',
      pluginName: '浏览器控制',
      run: () => {
        useAppStore
          .getState()
          .setSettingsOpen(true, 'plugin:pi-browser-control')
      }
    }
  ],
  settingsTab: BrowserControlSettingsTab,
  settingsTabLabel: '浏览器控制',
  settingsTabIcon: Globe
}
