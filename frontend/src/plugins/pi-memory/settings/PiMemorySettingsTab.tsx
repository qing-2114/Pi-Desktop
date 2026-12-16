import { useEffect, useMemo, useState } from 'react'
import {
  Brain,
  CheckCircle2,
  Database,
  Download,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle
} from 'lucide-react'
import type { TestCompressionModelResult } from '@shared/pi-memory-types'
import type { RendererPluginContext } from '@/types/plugin'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { usePiMemoryStore } from '../pi-memory-store'

const FOLLOW_DEFAULT_VALUE = '__follow_default__'

export function PiMemorySettingsTab({ ctx }: { ctx: RendererPluginContext }) {
  const models = useAppStore((s) => s.models)
  const {
    config,
    stats,
    fetchSnapshot,
    updateConfig,
    testCompressionModel,
    exportMarkdown,
    rebuildFts,
    clearProjectMemory,
    clearFailedJobs,
    retryFailedJobs
  } = usePiMemoryStore()

  const [globsDraft, setGlobsDraft] = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestCompressionModelResult | null>(null)
  const [rebuilding, setRebuilding] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)

  useEffect(() => {
    void fetchSnapshot({ cwd: ctx.activeWorkspacePath ?? undefined })
  }, [fetchSnapshot, ctx.activeWorkspacePath])

  useEffect(() => {
    setGlobsDraft(config.ignoreFileGlobs.join('\n'))
  }, [config.ignoreFileGlobs])

  const modelOptions = useMemo<Array<SelectOption<string>>>(() => {
    const list: Array<SelectOption<string>> = [
      { value: FOLLOW_DEFAULT_VALUE, label: '跟随应用默认模型' }
    ]
    for (const m of models) {
      const prov = m.providerId ?? m.provider
      list.push({
        value: `${prov}::${m.id}`,
        label: m.name || m.id,
        meta: m.provider
      })
    }
    return list
  }, [models])

  const selectedModelValue = config.compressionModel
    ? `${config.compressionModel.provider}::${config.compressionModel.id}`
    : FOLLOW_DEFAULT_VALUE

  const handleModelChange = (encoded: string) => {
    setTestResult(null)
    if (encoded === FOLLOW_DEFAULT_VALUE) {
      void updateConfig({ clearCompressionModel: true })
      return
    }
    const sep = encoded.indexOf('::')
    if (sep <= 0) return
    const provider = encoded.slice(0, sep)
    const id = encoded.slice(sep + 2)
    void updateConfig({ compressionModel: { provider, id } })
  }

  const handleTestModel = async () => {
    if (testing) return
    setTesting(true)
    setTestResult(null)
    try {
      const res = await testCompressionModel()
      setTestResult(res)
    } finally {
      setTesting(false)
    }
  }

  const handleSaveGlobs = () => {
    const parsed = globsDraft
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
    void updateConfig({ ignoreFileGlobs: parsed })
    ctx.notify('已保存忽略文件过滤规则', 'success', 'PI-Memory')
  }

  const handleExportMarkdown = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const res = await exportMarkdown({ cwd: ctx.activeWorkspacePath ?? undefined })
      if (!res) return
      useRightPanelStore.getState().openCodeSnippet({
        title: `PI-Memory-${res.workspaceName}.md`,
        language: 'markdown',
        kind: 'markdown',
        content: res.markdown
      })
      try {
        await navigator.clipboard?.writeText(res.markdown)
        ctx.notify('已在右侧预览导出 Markdown 并复制到剪贴板', 'success', 'PI-Memory')
      } catch {
        ctx.notify('已在右侧预览打开导出的 Markdown 文档', 'success', 'PI-Memory')
      }
    } finally {
      setExporting(false)
    }
  }

  const handleRebuildFts = async () => {
    if (rebuilding) return
    setRebuilding(true)
    try {
      await rebuildFts()
    } finally {
      setRebuilding(false)
    }
  }

  return (
    <div className="space-y-4">
      {/* Hard Isolation Banner */}
      <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
        <div className="space-y-0.5">
          <div className="font-semibold text-[var(--text-primary)]">
            双向硬隔离已启用（只读保护声明）
          </div>
          <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
            <code className="font-mono">pi-bot</code> 插件会话已启用双向硬隔离，不会读取或写入本记忆库；子代理（Subagent）与侧边临时询问仅允许只读检索，绝不产生自动写入。
          </p>
        </div>
      </div>

      {/* Basic Controls */}
      <div className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center gap-2">
          <Brain className="h-4 w-4 text-[var(--accent)]" />
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            核心采集与注入控制
          </span>
        </div>

        <label className="flex items-center justify-between gap-3 text-xs">
          <div>
            <div className="font-medium text-[var(--text-primary)]">
              启用后台自动观察采集
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              每轮对话结束后异步提炼架构决策、Bug 根因与项目规范，不阻塞主聊天流
            </div>
          </div>
          <input
            type="checkbox"
            checked={config.autoCapture}
            onChange={(e) => void updateConfig({ autoCapture: e.target.checked })}
            className="h-4 w-4 accent-[var(--accent)]"
          />
        </label>

        <label className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3 text-xs">
          <div>
            <div className="font-medium text-[var(--text-primary)]">
              启用会话启动自动注入
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              新建/加载工作区会话时，自动在系统提示词中注入置顶规范、近期会话摘要与紧凑索引
            </div>
          </div>
          <input
            type="checkbox"
            checked={config.autoInject}
            onChange={(e) => void updateConfig({ autoInject: e.target.checked })}
            className="h-4 w-4 accent-[var(--accent)]"
          />
        </label>

        {/* Token Budget Slider */}
        <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="font-medium text-[var(--text-primary)]">
                启动上下文注入 Token 预算
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                控制每次会话启动注入记忆的最大 Token 上限（当前工作区预计约{' '}
                <span className="font-mono">{stats.estimatedInjectedTokens}</span> tokens）
              </div>
            </div>
            <span className="shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent)]">
              {config.injectTokenBudget} tok
            </span>
          </div>
          <input
            type="range"
            min={500}
            max={4000}
            step={100}
            value={config.injectTokenBudget}
            onChange={(e) =>
              void updateConfig({ injectTokenBudget: Number(e.target.value) })
            }
            className="w-full accent-[var(--accent)]"
          />
          <div className="flex justify-between font-mono text-[10px] text-[var(--text-muted)]">
            <span>500</span>
            <span>2000 (推荐)</span>
            <span>4000</span>
          </div>
        </div>

        <label className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3 text-xs">
          <div>
            <div className="font-medium text-[var(--text-primary)]">
              接入飞书（pi-im）总控会话
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              允许通过飞书触发的工作区会话共享并沉淀工程记忆（仍与 pi-bot 严格隔离）
            </div>
          </div>
          <input
            type="checkbox"
            checked={config.includeFeishu}
            onChange={(e) => void updateConfig({ includeFeishu: e.target.checked })}
            className="h-4 w-4 accent-[var(--accent)]"
          />
        </label>
      </div>

      {/* Compression Model */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[var(--accent)]" />
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            后台异步压缩模型
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              记忆提炼专用模型
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              复用 Pi-App 已配置模型并强制关闭深度思考；推荐选用低价快速模型（如 Flash / Mini / DeepSeek Chat）
            </div>
          </div>
          <div className="flex items-center gap-2">
            <CustomSelect
              ariaLabel="记忆提炼专用模型"
              value={selectedModelValue}
              options={modelOptions}
              onChange={handleModelChange}
              className="min-w-[180px] max-w-[240px]"
              menuMinWidth={240}
            />
            <button
              type="button"
              disabled={testing}
              onClick={() => void handleTestModel()}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-border)] hover:text-[var(--accent)] disabled:opacity-50"
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>测试压缩模型</span>
            </button>
          </div>
        </div>

        {testResult && (
          <div
            className={`flex items-start gap-2 rounded-lg border p-2.5 text-[11px] ${
              testResult.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-[var(--text-primary)]'
                : 'border-rose-500/30 bg-rose-500/10 text-[var(--status-danger)]'
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
            ) : (
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
            )}
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="font-medium">
                {testResult.ok
                  ? `连接正常（${testResult.modelLabel} · ${testResult.latencyMs}ms）`
                  : `测试失败（${testResult.latencyMs}ms）`}
              </div>
              {testResult.ok && testResult.preview && (
                <div className="truncate font-mono text-[10.5px] text-[var(--text-secondary)]">
                  响应：{testResult.preview}
                </div>
              )}
              {!testResult.ok && testResult.error && (
                <div className="break-words">{testResult.error}</div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Privacy & Ignore Globs */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="text-xs font-semibold text-[var(--text-primary)]">
          隐私脱敏与文件过滤
        </div>

        <label className="flex items-center justify-between gap-3 text-xs">
          <div>
            <div className="font-medium text-[var(--text-primary)]">
              入库前自动脱敏密钥与凭据
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              自动清洗 API Key、JWT、Bearer Token、PEM 私钥与 .env 凭据，并始终剥离 &lt;private&gt;...&lt;/private&gt; 片段
            </div>
          </div>
          <input
            type="checkbox"
            checked={config.redactSecrets}
            onChange={(e) => void updateConfig({ redactSecrets: e.target.checked })}
            className="h-4 w-4 accent-[var(--accent)]"
          />
        </label>

        <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-medium text-[var(--text-secondary)]">
              忽略文件路径 Glob（每行一条）
            </label>
            <button
              type="button"
              onClick={handleSaveGlobs}
              className="rounded-md bg-[var(--accent)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-foreground)] hover:opacity-90"
            >
              保存规则
            </button>
          </div>
          <textarea
            rows={4}
            value={globsDraft}
            onChange={(e) => setGlobsDraft(e.target.value)}
            placeholder={'*.lock\ndist/**\nnode_modules/**'}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-2 font-mono text-[11px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>
      </div>

      {/* Maintenance & Queue */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-[var(--accent)]" />
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              本地数据库与队列维护
            </span>
          </div>
          <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
            工作区 {stats.projectCount} · 全局 {stats.globalCount} · 摘要 {stats.summaryCount} · 失败队列 {stats.queue.failedCount}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportMarkdown()}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-50"
          >
            {exporting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>导出工作区 Markdown</span>
          </button>

          <button
            type="button"
            disabled={rebuilding}
            onClick={() => void handleRebuildFts()}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${rebuilding ? 'animate-spin' : ''}`} />
            <span>重建 FTS5 索引</span>
          </button>

          {stats.queue.failedCount > 0 && (
            <>
              <button
                type="button"
                onClick={() => void retryFailedJobs()}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-border)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>重试失败队列 ({stats.queue.failedCount})</span>
              </button>
              <button
                type="button"
                onClick={() => void clearFailedJobs()}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-secondary)] hover:text-[var(--status-danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>清空失败队列</span>
              </button>
            </>
          )}

          {confirmClear ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmClear(false)
                  void clearProjectMemory({ cwd: ctx.activeWorkspacePath ?? undefined })
                }}
                className="h-7 rounded-lg bg-[var(--status-danger)] px-2.5 text-xs font-medium text-white"
              >
                确认清空当前工作区
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-rose-500/30 bg-[var(--status-danger-soft)] px-2.5 text-xs font-medium text-[var(--status-danger)] hover:opacity-90"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>清空当前工作区记忆</span>
            </button>
          )}
        </div>

        {stats.queue.lastError && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 font-mono text-[10.5px] text-amber-600 dark:text-amber-400">
            最近队列异常：{stats.queue.lastError}
          </div>
        )}
      </div>
    </div>
  )
}
