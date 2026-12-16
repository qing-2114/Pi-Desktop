import { Brain } from 'lucide-react'
import type { RendererPlugin } from '@/types/plugin'
import { MemoryToolCard } from './components/MemoryToolCard'
import { PiMemoryPanel } from './components/PiMemoryPanel'
import { usePiMemoryStore } from './pi-memory-store'
import { PiMemorySettingsTab } from './settings/PiMemorySettingsTab'

export const piMemoryPlugin: RendererPlugin = {
  manifest: {
    id: 'pi-memory',
    name: '工程记忆 (PI-Memory)',
    version: '0.1.0',
    description:
      '内置零依赖跨会话工程记忆引擎（node:sqlite FTS5 双轨检索 + 异步结构化提炼 + 3 层渐进披露 + 会话启动受控注入），与 pi-bot 严格双向硬隔离。',
    author: 'Pi-App',
    defaultEnabled: true
  },
  panels: [
    {
      id: 'pi-memory',
      title: '记忆',
      icon: 'brain',
      position: 'right',
      component: PiMemoryPanel
    }
  ],
  toolRenderers: {
    memory_search: MemoryToolCard,
    memory_timeline: MemoryToolCard,
    memory_get_observations: MemoryToolCard,
    memory_save: MemoryToolCard
  },
  slashCommands: [
    {
      name: 'memory',
      description: '打开右侧工程记忆面板，支持按关键词快速检索',
      usage: '/memory [关键词]',
      argumentHint: '[关键词]',
      source: 'plugin',
      pluginName: '工程记忆',
      run: (args, ctx) => {
        const keyword = args.trim()
        const store = usePiMemoryStore.getState()
        ctx.openPanel('pi-memory')
        if (keyword) {
          store.setActiveTab('project')
          store.setSearchQuery(keyword)
          void store.runSearch(keyword, { cwd: ctx.activeWorkspacePath ?? undefined })
        } else {
          void store.fetchSnapshot({ cwd: ctx.activeWorkspacePath ?? undefined })
        }
      }
    },
    {
      name: 'remember',
      description: '立即写入一条置顶记忆（前缀 global: 归入全局个人偏好）',
      usage: '/remember [global:]<记忆内容>',
      argumentHint: '[global:]<内容>',
      source: 'plugin',
      pluginName: '工程记忆',
      run: async (args, ctx) => {
        const raw = args.trim()
        const store = usePiMemoryStore.getState()
        ctx.openPanel('pi-memory')
        if (!raw) {
          store.openCreateModal('project')
          return
        }

        const isGlobal = /^global\s*[:：]/i.test(raw)
        const content = isGlobal ? raw.replace(/^global\s*[:：]\s*/i, '').trim() : raw
        if (!content) {
          store.openCreateModal(isGlobal ? 'global' : 'project')
          return
        }

        const title = content.length > 56 ? `${content.slice(0, 56)}…` : content
        await store.createObservation(
          {
            title,
            subtitle: content.slice(0, 120),
            narrative: content,
            facts: [content],
            scope: isGlobal ? 'global' : 'project',
            type: isGlobal ? 'preference' : 'convention',
            importance: 5,
            pinned: true,
            source: 'manual',
            sessionId: ctx.activeSessionId ?? undefined
          },
          { cwd: ctx.activeWorkspacePath ?? undefined }
        )
        store.setActiveTab(isGlobal ? 'global' : 'project')
      }
    }
  ],
  settingsTab: PiMemorySettingsTab,
  settingsTabLabel: '工程记忆',
  settingsTabIcon: Brain
}
