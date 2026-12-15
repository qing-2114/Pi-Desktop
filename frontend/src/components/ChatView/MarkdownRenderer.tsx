import { memo, useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy } from 'lucide-react'
import type { Highlighter } from 'shiki'
import { useAppStore } from '@/stores/app-store'
import { resolveTheme } from '@/utils/format'

let highlighterPromise: Promise<Highlighter> | null = null

async function getShikiHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = import('shiki').then(({ createHighlighter }) =>
      createHighlighter({
        themes: ['github-light', 'github-dark-dimmed'],
        langs: [
          'typescript',
          'tsx',
          'javascript',
          'jsx',
          'json',
          'bash',
          'shell',
          'css',
          'html',
          'markdown',
          'python',
          'yaml'
        ]
      })
    )
  }
  return highlighterPromise
}

const LANG_ALIAS: Record<string, string> = {
  ts: 'typescript',
  js: 'javascript',
  sh: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  md: 'markdown',
  py: 'python'
}

function ShikiCodeBlock({
  code,
  lang,
  isStreaming
}: {
  code: string
  lang: string
  isStreaming: boolean
}) {
  const themePref = useAppStore((s) => s.settings.theme)
  const resolved = resolveTheme(themePref)
  const [html, setHtml] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const normalizedLang = LANG_ALIAS[lang.toLowerCase()] ?? lang.toLowerCase()

  useEffect(() => {
    if (isStreaming) {
      setHtml(null)
      return
    }
    let cancelled = false
    getShikiHighlighter()
      .then((hl) => {
        if (cancelled) return
        const loaded = hl.getLoadedLanguages()
        const targetLang = loaded.includes(normalizedLang) ? normalizedLang : 'text'
        const rendered = hl.codeToHtml(code, {
          lang: targetLang,
          theme: resolved === 'dark' ? 'github-dark-dimmed' : 'github-light'
        })
        setHtml(rendered)
      })
      .catch(() => {
        if (!cancelled) setHtml(null)
      })
    return () => {
      cancelled = true
    }
  }, [code, normalizedLang, resolved, isStreaming])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // clipboard fallback ignored
    }
  }

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--code-bg)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--code-header-bg)] px-3 py-1.5 text-xs">
        <span className="font-mono text-[11px] font-medium lowercase text-[var(--text-secondary)]">
          {lang || 'text'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[var(--status-success)]" />
              <span className="text-[var(--status-success)]">已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      {html ? (
        <div
          className="shiki-wrap overflow-x-auto"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <pre className="overflow-x-auto p-3.5 font-mono text-[12.75px] leading-relaxed text-[var(--text-primary)]">
          <code>{code}</code>
        </pre>
      )}
    </div>
  )
}

interface MarkdownRendererProps {
  content: string
  isStreaming?: boolean
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  isStreaming = false
}: MarkdownRendererProps) {
  return (
    <div className="pi-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre({ children }) {
            return <>{children}</>
          },
          code({ className, children, ...props }) {
            const match = /language-([\w-]+)/.exec(className ?? '')
            const raw = String(children).replace(/\n$/, '')
            const isBlock = Boolean(match) || raw.includes('\n')
            if (isBlock) {
              return (
                <ShikiCodeBlock
                  code={raw}
                  lang={match?.[1] ?? 'text'}
                  isStreaming={isStreaming}
                />
              )
            }
            return (
              <code className={className} {...props}>
                {children}
              </code>
            )
          }
        }}
      >
        {content}
      </ReactMarkdown>
      {isStreaming && (
        <span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 rounded-xs bg-[var(--accent)] animate-pulse" />
      )}
    </div>
  )
})
