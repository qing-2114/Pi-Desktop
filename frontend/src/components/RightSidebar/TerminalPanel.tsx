import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Ban,
  Plus,
  RotateCcw,
  Terminal as TerminalIcon,
  Trash2,
  X
} from 'lucide-react'
import type { TerminalEvent } from '@shared/protocol'
import { getDesktopAPI, isElectronRuntime } from '@/services/desktop-client'

interface TerminalTabState {
  id: string
  title: string
  cwd: string
  shell: string
  alive: boolean
  output: string
  history: string[]
}

interface AnsiSpan {
  text: string
  color?: string
  bold?: boolean
  dim?: boolean
}

const ANSI_COLORS: Record<number, string> = {
  30: '#6b7280',
  31: '#f87171',
  32: '#4ade80',
  33: '#facc15',
  34: '#60a5fa',
  35: '#c084fc',
  36: '#22d3ee',
  37: '#e5e7eb',
  90: '#9ca3af',
  91: '#fca5a5',
  92: '#86efac',
  93: '#fde047',
  94: '#93c5fd',
  95: '#d8b4fe',
  96: '#67e8f9',
  97: '#ffffff'
}

const MAX_BUFFER_CHARS = 120_000

function parseAnsiText(raw: string): AnsiSpan[] {
  // Strip non-SGR CSI sequences and OSC sequences
  const cleaned = raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[A-HJKSTfhlsu]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')

  const regex = /\x1b\[([0-9;]*)m/g
  const spans: AnsiSpan[] = []
  let lastIdx = 0
  let color: string | undefined
  let bold = false
  let dim = false

  let match: RegExpExecArray | null
  while ((match = regex.exec(cleaned)) !== null) {
    if (match.index > lastIdx) {
      spans.push({
        text: cleaned.slice(lastIdx, match.index),
        color,
        bold,
        dim
      })
    }
    const codes = (match[1] || '0').split(';').map((c) => Number.parseInt(c, 10) || 0)
    for (const code of codes) {
      if (code === 0) {
        color = undefined
        bold = false
        dim = false
      } else if (code === 1) {
        bold = true
      } else if (code === 2) {
        dim = true
      } else if (code === 22) {
        bold = false
        dim = false
      } else if (code === 39) {
        color = undefined
      } else if (ANSI_COLORS[code]) {
        color = ANSI_COLORS[code]
      }
    }
    lastIdx = regex.lastIndex
  }

  if (lastIdx < cleaned.length) {
    spans.push({
      text: cleaned.slice(lastIdx),
      color,
      bold,
      dim
    })
  }

  return spans
}

const QUICK_COMMANDS = ['git status', 'ls', 'clear']

interface TerminalPanelProps {
  cwd?: string
}

export function TerminalPanel({ cwd }: TerminalPanelProps) {
  const isElectron = isElectronRuntime()
  const [tabs, setTabs] = useState<TerminalTabState[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [historyCursor, setHistoryCursor] = useState<number>(-1)

  const outputRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const initializedRef = useRef(false)

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeId) ?? tabs[0] ?? null,
    [tabs, activeId]
  )

  const spawnTerminal = useCallback(
    async (targetCwd?: string) => {
      const api = getDesktopAPI()
      if (!api) {
        const mockId = `mock-term-${Date.now()}`
        const mockTab: TerminalTabState = {
          id: mockId,
          title: `Shell ${tabs.length + 1}`,
          cwd: targetCwd || cwd || '/workspace',
          shell: 'mock',
          alive: true,
          output: `Pi Desktop Mock Terminal (${targetCwd || cwd || '/workspace'})\n当前为浏览器预览模式；在 Electron 桌面端将启动真实 PowerShell / Bash 会话。\n\n`,
          history: []
        }
        setTabs((prev) => [...prev, mockTab])
        setActiveId(mockId)
        return
      }

      try {
        const info = await api.terminal.create({ cwd: targetCwd || cwd })
        const nextTab: TerminalTabState = {
          ...info,
          output: '',
          history: []
        }
        setTabs((prev) => [...prev, nextTab])
        setActiveId(info.id)
      } catch (err) {
        const errId = `err-${Date.now()}`
        setTabs((prev) => [
          ...prev,
          {
            id: errId,
            title: 'Terminal',
            cwd: targetCwd || cwd || '',
            shell: 'shell',
            alive: false,
            output: `启动终端失败：${err instanceof Error ? err.message : String(err)}\n`,
            history: []
          }
        ])
        setActiveId(errId)
      }
    },
    [cwd, tabs.length]
  )

  // Auto-create first terminal when TerminalPanel mounts
  useEffect(() => {
    if (initializedRef.current) return
    initializedRef.current = true
    void spawnTerminal(cwd)
  }, [cwd, spawnTerminal])

  // Subscribe to Electron terminal stdout/stderr/exit stream
  useEffect(() => {
    const api = getDesktopAPI()
    if (!api) return
    return api.terminal.subscribe((ev: TerminalEvent) => {
      if (ev.type === 'terminal.data') {
        setTabs((prev) =>
          prev.map((t) => {
            if (t.id !== ev.terminalId) return t
            const combined = t.output + ev.data
            return {
              ...t,
              output:
                combined.length > MAX_BUFFER_CHARS
                  ? combined.slice(combined.length - MAX_BUFFER_CHARS)
                  : combined
            }
          })
        )
      } else if (ev.type === 'terminal.exit') {
        setTabs((prev) =>
          prev.map((t) =>
            t.id === ev.terminalId
              ? {
                  ...t,
                  alive: false,
                  output: `${t.output}\n[进程已退出，代码 ${ev.code ?? 0}]\n`
                }
              : t
          )
        )
      }
    })
  }, [])

  // Auto scroll output to bottom
  useEffect(() => {
    const el = outputRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [activeTab?.output, activeTab?.id])

  const sendCommand = async (rawCmd: string) => {
    if (!activeTab) return
    const cmd = rawCmd
    const trimmed = cmd.trim()

    if (trimmed === 'clear' || trimmed === 'cls') {
      setTabs((prev) =>
        prev.map((t) => (t.id === activeTab.id ? { ...t, output: '' } : t))
      )
      setInput('')
      setHistoryCursor(-1)
      return
    }

    const api = getDesktopAPI()
    if (trimmed) {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTab.id
            ? {
                ...t,
                history: [...t.history.slice(-99), trimmed],
                output: !api ? `${t.output}$ ${trimmed}\n(Mock 模式未执行真实命令)\n` : t.output
              }
            : t
        )
      )
    }

    setInput('')
    setHistoryCursor(-1)

    if (api && activeTab.alive) {
      await api.terminal.write(activeTab.id, `${cmd}\r\n`)
    }
  }

  const handleCloseTab = async (tabId: string) => {
    const api = getDesktopAPI()
    if (api) {
      await api.terminal.kill(tabId).catch(() => {})
    }
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId)
      if (activeId === tabId) {
        setActiveId(next[0]?.id ?? null)
      }
      return next
    })
  }

  const handleInterrupt = async () => {
    const api = getDesktopAPI()
    if (!api || !activeTab) return
    await api.terminal.interrupt(activeTab.id)
  }

  const handleClear = () => {
    if (!activeTab) return
    setTabs((prev) =>
      prev.map((t) => (t.id === activeTab.id ? { ...t, output: '' } : t))
    )
  }

  const handleRestart = async () => {
    if (!activeTab) {
      await spawnTerminal(cwd)
      return
    }
    const targetCwd = activeTab.cwd || cwd
    await handleCloseTab(activeTab.id)
    await spawnTerminal(targetCwd)
  }

  const parsedSpans = useMemo(
    () => (activeTab ? parseAnsiText(activeTab.output) : []),
    [activeTab?.output]
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0c0c0e] text-[#e4e4e7]">
      {/* Terminal Tab Bar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-[#141417] px-2 select-none">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab?.id
            return (
              <div
                key={tab.id}
                className={`group flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11.5px] transition-colors ${
                  isActive
                    ? 'bg-white/12 text-white font-medium'
                    : 'text-zinc-400 hover:bg-white/6 hover:text-zinc-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setActiveId(tab.id)}
                  className="flex items-center gap-1.5"
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      tab.alive ? 'bg-emerald-400' : 'bg-zinc-500'
                    }`}
                  />
                  <TerminalIcon className="h-3 w-3 opacity-75" />
                  <span>{tab.title}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCloseTab(tab.id)}
                  aria-label={`关闭 ${tab.title}`}
                  className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )
          })}

          <button
            type="button"
            onClick={() => void spawnTerminal(cwd)}
            title="新建终端标签"
            aria-label="新建终端标签"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/8 hover:text-white"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Right Controls */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void handleInterrupt()}
            title="发送中断信号 (Ctrl+C)"
            aria-label="发送中断信号"
            className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 font-mono text-[10.5px] text-zinc-400 transition-colors hover:bg-white/10 hover:text-rose-300"
          >
            <Ban className="h-3 w-3" />
            <span>^C</span>
          </button>
          <button
            type="button"
            onClick={handleClear}
            title="清屏 (Ctrl+L)"
            aria-label="清屏"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleRestart()}
            title="重启当前终端"
            aria-label="重启当前终端"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* CWD + Quick Commands Strip */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/8 bg-[#101013] px-3 py-1 text-[11px] text-zinc-400 select-none">
        <span className="min-w-0 truncate font-mono" title={activeTab?.cwd || cwd}>
          {activeTab?.cwd || cwd || (isElectron ? '默认目录' : 'Mock')}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {QUICK_COMMANDS.map((cmd) => (
            <button
              key={cmd}
              type="button"
              onClick={() => void sendCommand(cmd)}
              className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 transition-colors hover:bg-white/12 hover:text-white"
            >
              {cmd}
            </button>
          ))}
        </div>
      </div>

      {/* Output Stream */}
      <div
        ref={outputRef}
        onClick={() => {
          const sel = window.getSelection()?.toString()
          if (!sel) inputRef.current?.focus()
        }}
        className="flex-1 overflow-auto p-3 font-mono text-[12.5px] leading-[1.58] whitespace-pre-wrap break-all"
      >
        {!activeTab ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-zinc-500">
            <p className="text-xs">暂无活动终端</p>
            <button
              type="button"
              onClick={() => void spawnTerminal(cwd)}
              className="rounded-lg border border-white/15 bg-white/8 px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/14"
            >
              新建终端
            </button>
          </div>
        ) : parsedSpans.length === 0 ? (
          <span className="text-zinc-500">终端已就绪，输入命令并按 Enter 执行...</span>
        ) : (
          parsedSpans.map((span, i) => (
            <span
              key={i}
              style={{
                color: span.color,
                fontWeight: span.bold ? 600 : undefined,
                opacity: span.dim ? 0.65 : undefined
              }}
            >
              {span.text}
            </span>
          ))
        )}
      </div>

      {/* Interactive Command Input */}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void sendCommand(input)
        }}
        className="flex shrink-0 items-center gap-2 border-t border-white/10 bg-[#141417] px-3 py-2"
      >
        <span className="shrink-0 font-mono text-xs font-bold text-emerald-400 select-none">
          ❯
        </span>
        <input
          ref={inputRef}
          type="text"
          value={input}
          disabled={!activeTab || !activeTab.alive}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (!activeTab) return
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              const hist = activeTab.history
              if (hist.length === 0) return
              const nextCursor =
                historyCursor === -1
                  ? hist.length - 1
                  : Math.max(0, historyCursor - 1)
              setHistoryCursor(nextCursor)
              setInput(hist[nextCursor])
            } else if (e.key === 'ArrowDown') {
              e.preventDefault()
              const hist = activeTab.history
              if (historyCursor === -1) return
              if (historyCursor >= hist.length - 1) {
                setHistoryCursor(-1)
                setInput('')
              } else {
                const nextCursor = historyCursor + 1
                setHistoryCursor(nextCursor)
                setInput(hist[nextCursor])
              }
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !input) {
              e.preventDefault()
              void handleInterrupt()
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
              e.preventDefault()
              handleClear()
            }
          }}
          placeholder={
            activeTab?.alive
              ? '输入命令按 Enter 执行（↑↓ 历史记录 · Ctrl+L 清屏）'
              : '终端已退出，点击右上角重启'
          }
          aria-label="终端命令输入框"
          className="min-w-0 flex-1 bg-transparent font-mono text-[12.5px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
        />
      </form>
    </div>
  )
}
