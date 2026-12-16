import { CheckCircle2, Circle, ListChecks } from 'lucide-react'
import type {
  RendererPlugin,
  RendererPluginContext,
  ToolCardProps
} from '@/types/plugin'
import { useChecklistStore } from './checklist-store'

function ChecklistToolCard({ block }: ToolCardProps) {
  const rawItems = Array.isArray(block.args.items)
    ? (block.args.items as Array<{ title?: string; done?: boolean; tag?: string }>)
    : []

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-[var(--accent-border)] bg-[var(--bg-surface)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)] px-3.5 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <ListChecks className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
            Checklist 插件 · 任务清单同步
          </span>
          <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
            自定义渲染器
          </span>
        </div>
      </div>
      <div className="space-y-1.5 px-3.5 py-2.5">
        {rawItems.length === 0 ? (
          <div className="text-xs text-[var(--text-secondary)]">
            {block.resultText ?? '任务清单已同步'}
          </div>
        ) : (
          rawItems.map((item, idx) => (
            <div
              key={`${item.title ?? idx}-${idx}`}
              className="flex items-center justify-between gap-2 text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                {item.done ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
                ) : (
                  <Circle className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                )}
                <span
                  className={
                    item.done
                      ? 'truncate text-[var(--text-secondary)] line-through'
                      : 'truncate text-[var(--text-primary)]'
                  }
                >
                  {item.title ?? '未命名任务'}
                </span>
              </div>
              {item.tag && (
                <span className="shrink-0 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                  {item.tag}
                </span>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  )
}

function ChecklistSettingsTab({ ctx }: { ctx: RendererPluginContext }) {
  const { showCompleted, setShowCompleted } = useChecklistStore()

  return (
    <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
        Checklist 插件专属配置（settingsTab 插槽）
      </div>
      <label className="flex items-center justify-between gap-3 text-xs text-[var(--text-primary)]">
        <span>在任务卡片中显示已完成的任务</span>
        <input
          type="checkbox"
          checked={showCompleted}
          onChange={(e) => {
            setShowCompleted(e.target.checked)
            ctx.notify('已更新 Checklist 显示偏好', 'info')
          }}
          className="h-4 w-4 accent-[var(--accent)]"
        />
      </label>
    </div>
  )
}

export const demoChecklistPlugin: RendererPlugin = {
  manifest: {
    id: 'demo-checklist',
    name: '任务清单 (Checklist)',
    version: '0.1.0',
    description:
      '官方示范双端插件：展示自定义工具卡片渲染、/checklist 斜杠命令与独立设置页签。',
    author: 'Pi-App Demo',
    defaultEnabled: true
  },
  toolRenderers: {
    checklist_update: ChecklistToolCard
  },
  slashCommands: [
    {
      name: 'checklist',
      description: '使用 /checklist <内容> 快速添加一条待办',
      usage: '/checklist [待办内容]',
      source: 'plugin',
      pluginName: '任务清单',
      run: (args, ctx) => {
        const trimmed = args.trim()
        if (trimmed) {
          useChecklistStore.getState().addItem(trimmed, 'Slash')
          ctx.notify(`已添加任务「${trimmed}」`, 'success', 'Checklist 插件')
        } else {
          ctx.notify('请输入任务内容，例如：/checklist 验收界面细节', 'info')
        }
      }
    }
  ],
  settingsTab: ChecklistSettingsTab,
  settingsTabLabel: '任务清单',
  settingsTabIcon: ListChecks
}
