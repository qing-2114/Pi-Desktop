import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  FileCode,
  Image as ImageIcon,
  Layers,
  Paperclip,
  Square,
  X,
  Zap
} from 'lucide-react'
import type { Attachment } from '@/types/models'
import type { SlashCommandDefinition } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import {
  abortSession,
  compactSession,
  followUpSession,
  sendPrompt,
  steerSession
} from '@/services/session-runtime'
import { getPluginSlashCommands } from '@/plugins/registry'
import { createPluginContext } from '@/plugins/context'
import { formatTokens } from '@/utils/format'
import { ModelThinkingControl } from './ModelThinkingControl'

export function Composer() {
  const {
    activeSessionId,
    sessions,
    models,
    settings,
    composerDraft,
    composerAutoSubmitNonce,
    setComposerDraft,
    setSessionModel,
    setSessionThinking,
    clearSessionMessages,
    pushToast,
    requestExtensionUI
  } = useAppStore()

  const session = sessions[activeSessionId]
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const [modelThinkingOpen, setModelThinkingOpen] = useState(false)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const contextPopoverRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!contextOpen) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        contextPopoverRef.current &&
        !contextPopoverRef.current.contains(target)
      ) {
        setContextOpen(false)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    return () => window.removeEventListener('mousedown', onPointerDown)
  }, [contextOpen])

  const contextPct = session
    ? Math.min(
        100,
        Math.round(
          (session.usage.contextUsed / Math.max(1, session.usage.contextWindow)) *
            100
        )
      )
    : 0

  const contextTone =
    contextPct >= 85
      ? 'text-[var(--status-danger)] border-[var(--status-danger-soft)] bg-[var(--status-danger-soft)]'
      : contextPct >= 65
        ? 'text-[var(--status-warning)] border-[var(--status-warning-soft)] bg-[var(--status-warning-soft)]'
        : 'text-[var(--text-secondary)] border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'

  const isStreaming =
    session?.status === 'streaming' || session?.status === 'waiting_ui'

  // Built-in + enabled plugin slash commands
  const allCommands = useMemo<
    Array<SlashCommandDefinition & { pluginId?: string }>
  >(() => {
    const builtins: Array<SlashCommandDefinition & { pluginId?: string }> = [
      {
        name: 'clear',
        description: '清空当前会话的历史消息并重置上下文统计',
        usage: '/clear',
        source: 'builtin',
        run: () => {
          clearSessionMessages(activeSessionId)
          pushToast('已清空当前会话', 'info')
        }
      },
      {
        name: 'compact',
        description: '压缩当前会话历史上下文以释放 Token 空间',
        usage: '/compact',
        source: 'builtin',
        run: () => {
          void compactSession(activeSessionId)
        }
      },
      {
        name: 'confirm',
        description: '演示 Pi Extension 阻塞确认弹窗（confirm）',
        usage: '/confirm',
        source: 'builtin',
        run: async () => {
          const res = await requestExtensionUI(
            activeSessionId,
            {
              kind: 'confirm',
              title: '确认执行危险清理操作？',
              message:
                '此操作将清理 dist/ 与 .cache/ 下的全部临时产物（Mock 演示，不会改动真实磁盘）。',
              confirmLabel: '确认清理',
              cancelLabel: '取消',
              destructive: true
            },
            'workspace-cleaner'
          )
          pushToast(
            res.cancelled
              ? '已取消清理操作'
              : res.value
                ? '用户点击了「确认清理」'
                : '用户拒绝了操作',
            res.cancelled ? 'info' : 'success'
          )
        }
      },
      {
        name: 'editor',
        description: '演示 Pi Extension 多行代码编辑弹窗（editor）',
        usage: '/editor',
        source: 'builtin',
        run: async () => {
          const res = await requestExtensionUI(
            activeSessionId,
            {
              kind: 'editor',
              title: '编辑提交信息 / 配置片段',
              message: '修改下方内容后按 Ctrl+Enter 或点击保存：',
              language: 'json',
              initialText: JSON.stringify(
                {
                  theme: settings.theme,
                  thinkingLevel: session?.thinkingLevel ?? 'medium',
                  mockPreview: true
                },
                null,
                2
              )
            },
            'config-editor'
          )
          pushToast(
            res.cancelled
              ? '已关闭编辑器弹窗'
              : `已保存编辑内容（${String(res.value).length} 字符）`,
            res.cancelled ? 'info' : 'success'
          )
        }
      }
    ]
    const pluginCmds = getPluginSlashCommands(settings.enabledPlugins)
    return [...builtins, ...pluginCmds]
  }, [
    activeSessionId,
    clearSessionMessages,
    pushToast,
    requestExtensionUI,
    session?.thinkingLevel,
    settings.enabledPlugins,
    settings.theme
  ])

  const slashMatch = useMemo(() => {
    if (slashDismissed) return null
    if (!composerDraft.startsWith('/')) return null
    const spaceIdx = composerDraft.indexOf(' ')
    if (spaceIdx !== -1) return null
    const query = composerDraft.slice(1).toLowerCase()
    const filtered = allCommands.filter(
      (c) =>
        c.name.toLowerCase().includes(query) ||
        c.description.toLowerCase().includes(query)
    )
    return filtered.length > 0 ? filtered : null
  }, [composerDraft, allCommands, slashDismissed])

  useEffect(() => {
    setSlashIndex(0)
  }, [slashMatch?.length])

  // Auto-resize textarea height
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 196)}px`
  }, [composerDraft])

  const executeSubmit = async (
    overrideText?: string,
    streamMode: 'steer' | 'follow_up' = 'steer'
  ) => {
    const raw = (overrideText ?? composerDraft).trim()
    if (!raw && attachments.length === 0) return
    if (!session) return

    // Check if it's a slash command
    if (raw.startsWith('/')) {
      const [cmdToken, ...rest] = raw.slice(1).split(/\s+/)
      const matched = allCommands.find(
        (c) => c.name.toLowerCase() === cmdToken.toLowerCase()
      )
      if (matched) {
        setComposerDraft('')
        setSlashDismissed(false)
        await matched.run(
          rest.join(' '),
          createPluginContext(matched.pluginId ?? 'builtin')
        )
        return
      }
    }

    const currentAttachments = [...attachments]
    setComposerDraft('')
    setAttachments([])
    setSlashDismissed(false)

    if (isStreaming) {
      if (streamMode === 'follow_up') {
        followUpSession(session.id, raw)
      } else {
        steerSession(session.id, raw)
      }
      return
    }

    void sendPrompt(session.id, raw || '请查看我发送的附件', currentAttachments)
  }

  // Handle plugin autoSubmit request
  const lastNonceRef = useRef(composerAutoSubmitNonce)
  useEffect(() => {
    if (composerAutoSubmitNonce !== lastNonceRef.current) {
      lastNonceRef.current = composerAutoSubmitNonce
      if (composerDraft.trim()) {
        void executeSubmit(composerDraft)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerAutoSubmitNonce])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashMatch) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSlashIndex((i) => (i + 1) % slashMatch.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSlashIndex((i) => (i - 1 + slashMatch.length) % slashMatch.length)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setSlashDismissed(true)
        return
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault()
        const picked = slashMatch[slashIndex]
        if (picked) {
          if (picked.usage?.includes('[')) {
            setComposerDraft(`/${picked.name} `)
          } else {
            void executeSubmit(`/${picked.name}`)
          }
        }
        return
      }
    }

    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      const isMod = e.ctrlKey || e.metaKey
      if (isStreaming) {
        if (isMod) {
          e.preventDefault()
          void executeSubmit(undefined, 'follow_up')
        } else if (!e.shiftKey) {
          e.preventDefault()
          void executeSubmit(undefined, 'steer')
        }
        return
      }

      if (settings.sendShortcut === 'enter') {
        if (!e.shiftKey) {
          e.preventDefault()
          void executeSubmit()
        }
      } else if (isMod) {
        e.preventDefault()
        void executeSubmit()
      }
    }
  }

  const handleFilePick = (files: FileList | null) => {
    if (!files || files.length === 0) return
    Array.from(files).forEach((file) => {
      const isImg = file.type.startsWith('image/')
      const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      if (isImg) {
        const reader = new FileReader()
        reader.onload = () => {
          setAttachments((prev) => [
            ...prev,
            {
              id,
              kind: 'image',
              name: file.name,
              mimeType: file.type,
              sizeBytes: file.size,
              dataUrl: typeof reader.result === 'string' ? reader.result : undefined
            }
          ])
        }
        reader.readAsDataURL(file)
      } else {
        setAttachments((prev) => [
          ...prev,
          {
            id,
            kind: 'file',
            name: file.name,
            mimeType: file.type || 'text/plain',
            sizeBytes: file.size
          }
        ])
      }
    })
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items
    if (!items) return
    const pastedFiles: File[] = []
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile()
        if (f) pastedFiles.push(f)
      }
    }
    if (pastedFiles.length > 0) {
      const dt = new DataTransfer()
      pastedFiles.forEach((f) => dt.items.add(f))
      handleFilePick(dt.files)
      pushToast(`已粘贴 ${pastedFiles.length} 个附件`, 'info')
    }
  }

  return (
    <div className="shrink-0 bg-[var(--bg-canvas)] px-4 pb-4 pt-1 sm:px-6">
      <div className="relative mx-auto w-full max-w-[820px]">
        {/* Slash Command Popover */}
        {slashMatch && (
          <div
            className="absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1.5 animate-fade-in-up"
            style={{ boxShadow: 'var(--shadow-lg)' }}
          >
            <div className="flex items-center justify-between px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <span>斜杠命令 · Slash Commands</span>
              <span className="font-normal">↑↓ 选择 · Enter / Tab 执行</span>
            </div>
            <div className="max-h-56 overflow-y-auto">
              {slashMatch.map((cmd, idx) => {
                const active = idx === slashIndex
                return (
                  <button
                    key={cmd.name}
                    type="button"
                    onMouseEnter={() => setSlashIndex(idx)}
                    onClick={() => {
                      if (cmd.usage?.includes('[')) {
                        setComposerDraft(`/${cmd.name} `)
                        textareaRef.current?.focus()
                      } else {
                        void executeSubmit(`/${cmd.name}`)
                      }
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                      active
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface)]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold">
                          /{cmd.name}
                        </span>
                        {cmd.source === 'plugin' && (
                          <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.2 text-[10px] font-medium text-[var(--text-secondary)]">
                            {cmd.pluginName ?? '插件'}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
                        {cmd.description}
                      </div>
                    </div>
                    {cmd.usage && (
                      <span className="hidden shrink-0 font-mono text-[10.5px] text-[var(--text-muted)] sm:inline">
                        {cmd.usage}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* Composer Card */}
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] transition-colors focus-within:border-[var(--accent-border)] focus-within:bg-[var(--bg-canvas)] focus-within:shadow-sm">
          {/* Attachments Strip */}
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] px-3.5 pt-3 pb-2.5">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs text-[var(--text-primary)]"
                >
                  {att.kind === 'image' && att.dataUrl ? (
                    <img
                      src={att.dataUrl}
                      alt={att.name}
                      className="h-5 w-5 rounded object-cover"
                    />
                  ) : att.kind === 'image' ? (
                    <ImageIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                  ) : (
                    <FileCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                  )}
                  <span className="max-w-[150px] truncate">{att.name}</span>
                  <button
                    type="button"
                    aria-label={`移除附件 ${att.name}`}
                    onClick={() =>
                      setAttachments((prev) => prev.filter((a) => a.id !== att.id))
                    }
                    className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Textarea */}
          <textarea
            ref={textareaRef}
            rows={2}
            value={composerDraft}
            onChange={(e) => {
              setComposerDraft(e.target.value)
              if (slashDismissed && !e.target.value.startsWith('/')) {
                setSlashDismissed(false)
              }
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              isStreaming
                ? '运行中：Enter 立即插话，Ctrl+Enter 排队追问...'
                : '输入指令，键入 / 唤起命令，支持粘贴图片或添加附件...'
            }
            className="block max-h-48 w-full resize-none bg-transparent px-4 pt-3 pb-2 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />

          {/* Action Toolbar */}
          <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
            <div className="flex items-center gap-1">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  handleFilePick(e.target.files)
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="添加文件或图片附件"
                className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <Paperclip className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">附件</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {session && (
                <>
                  {/* Combined Model & Thinking Level Control */}
                  <ModelThinkingControl
                    open={modelThinkingOpen}
                    onOpenChange={(nextOpen) => {
                      setModelThinkingOpen(nextOpen)
                      if (nextOpen) setContextOpen(false)
                    }}
                    model={session.model}
                    models={models}
                    thinkingLevel={session.thinkingLevel}
                    onSelectModel={(m) => setSessionModel(session.id, m)}
                    onSelectThinking={(lvl) =>
                      setSessionThinking(session.id, lvl)
                    }
                  />

                  {/* Context Usage Pill */}
                  <div ref={contextPopoverRef} className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        setContextOpen((v) => !v)
                        setModelThinkingOpen(false)
                      }}
                      title={`上下文占用 ${formatTokens(session.usage.contextUsed)} / ${formatTokens(session.usage.contextWindow)}`}
                      className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 font-mono text-xs font-medium transition-colors ${contextTone}`}
                    >
                      <Zap className="h-3 w-3" />
                      <span>{contextPct}%</span>
                    </button>

                  {contextOpen && (
                    <div
                      className="absolute bottom-10 right-0 z-40 w-60 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 text-xs animate-fade-in-up"
                      style={{ boxShadow: 'var(--shadow-lg)' }}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[var(--text-primary)]">
                          上下文占用
                        </span>
                        <span className="font-mono font-semibold text-[var(--accent)]">
                          {contextPct}%
                        </span>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            contextPct >= 85
                              ? 'bg-[var(--status-danger)]'
                              : contextPct >= 65
                                ? 'bg-[var(--status-warning)]'
                                : 'bg-[var(--accent)]'
                          }`}
                          style={{ width: `${Math.max(contextPct, 2)}%` }}
                        />
                      </div>
                      <div className="mt-2 flex items-center justify-between font-mono text-[11px] text-[var(--text-secondary)]">
                        <span>{formatTokens(session.usage.contextUsed)} used</span>
                        <span>{formatTokens(session.usage.contextWindow)} max</span>
                      </div>
                      <div className="mt-2.5 grid grid-cols-2 gap-1.5 border-t border-[var(--border-subtle)] pt-2.5 text-[11px]">
                        <div className="rounded-md bg-[var(--bg-surface)] px-2 py-1">
                          <span className="text-[var(--text-muted)]">In </span>
                          <span className="font-mono text-[var(--text-primary)]">
                            {formatTokens(session.usage.inputTokens)}
                          </span>
                        </div>
                        <div className="rounded-md bg-[var(--bg-surface)] px-2 py-1">
                          <span className="text-[var(--text-muted)]">Out </span>
                          <span className="font-mono text-[var(--text-primary)]">
                            {formatTokens(session.usage.outputTokens)}
                          </span>
                        </div>
                      </div>
                      {session.messages.length > 0 && session.status === 'idle' && (
                        <button
                          type="button"
                          onClick={() => {
                            setContextOpen(false)
                            void compactSession(session.id)
                          }}
                          className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]"
                        >
                          <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
                          <span>压缩上下文</span>
                        </button>
                      )}
                    </div>
                  )}
                  </div>
                </>
              )}

              {isStreaming ? (
                <button
                  type="button"
                  onClick={() => session && abortSession(session.id)}
                  title="停止生成"
                  aria-label="停止生成"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--status-danger)] text-[var(--accent-foreground)] transition-opacity hover:opacity-85"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void executeSubmit()}
                  disabled={!composerDraft.trim() && attachments.length === 0}
                  title="发送消息"
                  aria-label="发送消息"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-foreground)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-35"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
