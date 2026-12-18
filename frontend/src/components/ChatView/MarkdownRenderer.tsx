import { memo, useEffect, useMemo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy, PanelRight } from 'lucide-react'
import type { Highlighter } from 'shiki'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { getDesktopAPI } from '@/services/desktop-client'
import { resolveTheme } from '@/utils/format'
import { buildMentionRegex, splitTextByMentions } from '@/utils/mentions'
import {
  isExternalWebHref,
  isLikelyLocalFilePath,
  isLocalFileHref,
  openExternalLink,
  openFileContextMenu
} from '@/components/common/FileContextMenu'
import {
  openImageContextMenu,
  openImageLightbox,
  type ImageLightboxItem
} from '@/components/common/ImageLightbox'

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
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() =>
              useRightPanelStore.getState().openCodeSnippet({
                language: lang || 'text',
                content: code
              })
            }
            title="在右侧边栏预览代码"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <PanelRight className="h-3 w-3" />
            <span>预览</span>
          </button>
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
  cwd?: string
  mentionNames?: readonly string[]
}

interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

const MENTION_SKIP_TAGS = new Set(['code', 'pre', 'a', 'script', 'style'])

function hasClassName(node: HastNode, target: string): boolean {
  const cls = node.properties?.className
  if (Array.isArray(cls)) return cls.includes(target)
  if (typeof cls === 'string') return cls.split(/\s+/).includes(target)
  return false
}

function createMentionRehypePlugin(mentionRegex: RegExp) {
  return () => {
    const transform = (node: HastNode) => {
      if (!node.children || node.children.length === 0) return
      if (
        node.type === 'element' &&
        ((node.tagName && MENTION_SKIP_TAGS.has(node.tagName)) ||
          hasClassName(node, 'pi-mention'))
      ) {
        return
      }

      let changed = false
      const nextChildren: HastNode[] = []

      for (const child of node.children) {
        if (child.type === 'text' && typeof child.value === 'string' && child.value.includes('@')) {
          const segments = splitTextByMentions(child.value, mentionRegex)
          if (segments.some((seg) => seg.isMention)) {
            changed = true
            for (const seg of segments) {
              if (seg.isMention) {
                nextChildren.push({
                  type: 'element',
                  tagName: 'span',
                  properties: { className: ['pi-mention'] },
                  children: [{ type: 'text', value: seg.text }]
                })
              } else {
                nextChildren.push({ type: 'text', value: seg.text })
              }
            }
            continue
          }
        }
        transform(child)
        nextChildren.push(child)
      }

      if (changed) {
        node.children = nextChildren
      }
    }

    return transform
  }
}

function safeMarkdownUrlTransform(url: string): string {
  const trimmed = url.trim()
  if (!trimmed) return ''
  if (/^(javascript|vbscript|data):/i.test(trimmed)) {
    return ''
  }
  return trimmed
}

function MarkdownImage({
  src,
  alt,
  cwd,
  className,
  onClick,
  ...props
}: React.ImgHTMLAttributes<HTMLImageElement> & { cwd?: string }) {
  const targetSrc = (src ?? '').trim()
  const isRemoteOrData = /^(https?:|data:|blob:)/i.test(targetSrc)
  const [resolvedSrc, setResolvedSrc] = useState<string>(
    isRemoteOrData ? targetSrc : ''
  )

  useEffect(() => {
    if (!targetSrc) {
      setResolvedSrc('')
      return
    }
    if (isRemoteOrData) {
      setResolvedSrc(targetSrc)
      return
    }
    const api = getDesktopAPI()
    if (!api) {
      setResolvedSrc(targetSrc)
      return
    }
    let cancelled = false
    api.fs
      .readPreview(targetSrc, cwd)
      .then((res) => {
        if (!cancelled && res.dataUrl) {
          setResolvedSrc(res.dataUrl)
        }
      })
      .catch(() => {
        if (!cancelled) setResolvedSrc('')
      })
    return () => {
      cancelled = true
    }
  }, [targetSrc, isRemoteOrData, cwd])

  const displaySrc = resolvedSrc || targetSrc
  const lightboxItem: ImageLightboxItem | null = displaySrc
    ? {
        src: displaySrc,
        title: alt || (isRemoteOrData ? '图像预览' : targetSrc.split(/[\\/]/).pop()),
        filePath: isRemoteOrData ? undefined : targetSrc,
        baseDir: cwd
      }
    : null

  return (
    <img
      src={displaySrc}
      alt={alt ?? ''}
      onClick={(e) => {
        onClick?.(e)
        if (e.defaultPrevented || !lightboxItem) return
        openImageLightbox(lightboxItem)
      }}
      onContextMenu={(e) => {
        if (!lightboxItem) return
        e.preventDefault()
        e.stopPropagation()
        openImageContextMenu({
          x: e.clientX,
          y: e.clientY,
          image: lightboxItem
        })
      }}
      title="点击查看大图，右键更多操作"
      className={`my-2 max-w-full cursor-zoom-in rounded-lg border border-[var(--border-subtle)] ${className ?? ''}`}
      {...props}
    />
  )
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  isStreaming = false,
  cwd,
  mentionNames
}: MarkdownRendererProps) {
  const rehypePlugins = useMemo(() => {
    const regex = buildMentionRegex(mentionNames)
    return regex ? [createMentionRehypePlugin(regex)] : undefined
  }, [mentionNames])

  return (
    <div
      className={
        isStreaming
          ? 'pi-markdown pi-markdown-streaming animate-stream-fade'
          : 'pi-markdown'
      }
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={rehypePlugins}
        urlTransform={safeMarkdownUrlTransform}
        components={{
          pre({ children }) {
            return <>{children}</>
          },
          a({ href, children, onClick, onContextMenu, ...props }) {
            const targetHref = href?.trim() ?? ''
            const isLocal = isLocalFileHref(targetHref)
            const isExternal = isExternalWebHref(targetHref)

            return (
              <a
                href={targetHref}
                onClick={(e) => {
                  onClick?.(e)
                  if (e.defaultPrevented) return
                  if (isExternal) {
                    e.preventDefault()
                    void openExternalLink(targetHref)
                  } else if (isLocal) {
                    e.preventDefault()
                    void useRightPanelStore
                      .getState()
                      .openFilePreview(targetHref, { baseDir: cwd })
                  }
                }}
                onContextMenu={(e) => {
                  onContextMenu?.(e)
                  if (window.getSelection()?.toString().trim()) return
                  if (isLocal) {
                    e.preventDefault()
                    e.stopPropagation()
                    openFileContextMenu({
                      x: e.clientX,
                      y: e.clientY,
                      targetPath: targetHref,
                      baseDir: cwd
                    })
                  }
                }}
                title={isLocal ? '左键在右侧边栏预览，右键查看更多选项' : props.title}
                {...props}
              >
                {children}
              </a>
            )
          },
          img({ src, alt, onClick, className, ...props }) {
            return (
              <MarkdownImage
                src={src}
                alt={alt}
                cwd={cwd}
                onClick={onClick}
                className={className}
                {...props}
              />
            )
          },
          code({ className, children, onClick, onContextMenu, ...props }) {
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
            const isFilePath = isLikelyLocalFilePath(raw)
            return (
              <code
                className={
                  isFilePath
                    ? `${className ?? ''} cursor-pointer transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]`
                    : className
                }
                onClick={
                  isFilePath
                    ? (e) => {
                        onClick?.(e)
                        if (e.defaultPrevented) return
                        void useRightPanelStore
                          .getState()
                          .openFilePreview(raw.trim(), { baseDir: cwd })
                      }
                    : onClick
                }
                onContextMenu={
                  isFilePath
                    ? (e) => {
                        onContextMenu?.(e)
                        if (window.getSelection()?.toString().trim()) return
                        e.preventDefault()
                        e.stopPropagation()
                        openFileContextMenu({
                          x: e.clientX,
                          y: e.clientY,
                          targetPath: raw.trim(),
                          baseDir: cwd
                        })
                      }
                    : onContextMenu
                }
                title={isFilePath ? '左键在右侧边栏预览，右键查看更多选项' : props.title}
                {...props}
              >
                {children}
              </code>
            )
          }
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
})
