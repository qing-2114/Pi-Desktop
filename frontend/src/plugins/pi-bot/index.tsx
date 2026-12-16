import { Bot } from 'lucide-react'
import type { RendererPlugin } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import { BotsWorkspace } from './components/BotsWorkspace'
import { usePiBotTotalUnread } from './pi-bot-store'
import { PiBotSettingsTab } from './settings/PiBotSettingsTab'

export const piBotPlugin: RendererPlugin = {
  manifest: {
    id: 'pi-bot',
    name: 'Pi-Bot 智能体团队 (pi-bot)',
    version: '0.1.0',
    description:
      '飞书风 Bots 工作区：内置日常主管 Bot，支持自定义多 Bot、几何动态头像、隔离四层记忆、跨模型子会话、群聊协作、定时例程、Muse 主动发现与摸鱼飞书联动。',
    author: 'Pi-App',
    defaultEnabled: true
  },
  mainViews: [
    {
      id: 'bots',
      label: 'Bots',
      icon: Bot,
      useBadgeCount: usePiBotTotalUnread,
      component: BotsWorkspace
    }
  ],
  slashCommands: [
    {
      name: 'bots',
      description: '切换到 Pi-Bot 飞书风 Bots 工作区',
      usage: '/bots',
      source: 'plugin',
      pluginName: 'Pi-Bot 智能体团队',
      run: () => {
        useAppStore.getState().setActiveMainViewId('pi-bot:bots')
      }
    }
  ],
  settingsTab: PiBotSettingsTab,
  settingsTabLabel: 'Pi-Bot 团队',
  settingsTabIcon: Bot
}
