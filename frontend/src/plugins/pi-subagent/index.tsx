import { Bot } from 'lucide-react'
import type { RendererPlugin } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import { SubagentSettingsTab } from './SubagentSettingsTab'
import { SubagentToolCard } from './SubagentToolCard'

export const piSubagentPlugin: RendererPlugin = {
  manifest: {
    id: 'pi-subagent',
    name: '多 Agent 协作 (pi-subagent)',
    version: '0.1.0',
    description:
      '启用后 Agent 可根据任务智能分配单任务、并行或链式 Subagent；会话右上角实时展示工作中的 Agent 数量，点击即可切入子会话并支持输入框直接对话。',
    author: 'Pi-App',
    defaultEnabled: true
  },
  toolRenderers: {
    subagent: SubagentToolCard
  },
  slashCommands: [
    {
      name: 'subagent',
      description: '打开多 Agent 协作 (pi-subagent) 角色与并发配置',
      usage: '/subagent',
      source: 'plugin',
      pluginName: '多 Agent 协作',
      run: () => {
        useAppStore.getState().setSettingsOpen(true, 'plugin:pi-subagent')
      }
    }
  ],
  settingsTab: SubagentSettingsTab,
  settingsTabLabel: '多 Agent 协作',
  settingsTabIcon: Bot
}
