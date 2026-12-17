import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Bug,
  Code2,
  ExternalLink,
  Globe,
  RefreshCw,
  X
} from 'lucide-react'
import { getDesktopAPI, isElectronRuntime } from '@/services/desktop-client'
import { subscribePluginEvent } from '@/plugins/event-bus'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { openExternalLink } from '@/components/common/FileContextMenu'

interface ElectronWebViewElement extends HTMLElement {
  src: string
  canGoBack(): boolean
  canGoForward(): boolean
  goBack(): void
  goForward(): void
  reload(): void
  stop(): void
  loadURL(url: string): Promise<void>
  getURL(): string
  isDevToolsOpened(): boolean
  openDevTools(): void
  closeDevTools(): void
}

const QUICK_BOOKMARKS = [
  { label: 'localhost:5173', url: 'http://localhost:5173' },
  { label: 'localhost:3000', url: 'http://localhost:3000' },
  { label: 'localhost:8080', url: 'http://localhost:8080' },
  { label: 'GitHub', url: 'https://github.com' }
]

export function BrowserPanel() {
  const { browserUrl, browserNavNonce, navigateBrowser } = useRightPanelStore()
  const isElectron = isElectronRuntime()

  const [addressInput, setAddressInput] = useState(browserUrl)
  const [currentUrl, setCurrentUrl] = useState(browserUrl)
  const [loading, setLoading] = useState(false)
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [iframeKey, setIframeKey] = useState(0)
  const [isRemoteDebugging, setIsRemoteDebugging] = useState(false)

  const webviewRef = useRef<ElectronWebViewElement | null>(null)
  const lastNavNonceRef = useRef(browserNavNonce)

  useEffect(() => {
    return subscribePluginEvent(
      'pi-browser-control',
      'builtin_debug_state',
      (payload) => {
        const rec = (payload ?? {}) as { attached?: boolean }
        setIsRemoteDebugging(Boolean(rec.attached))
      }
    )
  }, [])

  // Sync external navigateBrowser() calls
  useEffect(() => {
    if (browserNavNonce !== lastNavNonceRef.current) {
      lastNavNonceRef.current = browserNavNonce
      setAddressInput(browserUrl)
      setCurrentUrl(browserUrl)
      setLoadError(null)
      if (isElectron && webviewRef.current) {
        try {
          void webviewRef.current.loadURL(browserUrl)
        } catch {
          webviewRef.current.src = browserUrl
        }
      }
    }
  }, [browserNavNonce, browserUrl, isElectron])

  // Attach Electron <webview> lifecycle listeners
  useEffect(() => {
    if (!isElectron) return
    const wv = webviewRef.current
    if (!wv) return

    const syncNav = () => {
      try {
        setCanGoBack(wv.canGoBack())
        setCanGoForward(wv.canGoForward())
        const url = wv.getURL()
        if (url) {
          setCurrentUrl(url)
          setAddressInput(url)
        }
      } catch {
        // webview may not be ready yet
      }
    }

    const onStart = () => {
      setLoading(true)
      setLoadError(null)
    }
    const onStop = () => {
      setLoading(false)
      syncNav()
    }
    const onNavigate = (e: Event) => {
      const ev = e as Event & { url?: string }
      if (ev.url) {
        setCurrentUrl(ev.url)
        setAddressInput(ev.url)
      }
      syncNav()
    }
    const onFail = (e: Event) => {
      const ev = e as Event & {
        errorCode?: number
        errorDescription?: string
        isMainFrame?: boolean
      }
      if (ev.isMainFrame && ev.errorCode !== -3) {
        setLoading(false)
        setLoadError(ev.errorDescription || `加载失败 (code ${ev.errorCode ?? '?'})`)
      }
    }

    wv.addEventListener('did-start-loading', onStart)
    wv.addEventListener('did-stop-loading', onStop)
    wv.addEventListener('did-navigate', onNavigate)
    wv.addEventListener('did-navigate-in-page', onNavigate)
    wv.addEventListener('did-fail-load', onFail)

    return () => {
      wv.removeEventListener('did-start-loading', onStart)
      wv.removeEventListener('did-stop-loading', onStop)
      wv.removeEventListener('did-navigate', onNavigate)
      wv.removeEventListener('did-navigate-in-page', onNavigate)
      wv.removeEventListener('did-fail-load', onFail)
    }
  }, [isElectron])

  const handleGo = (rawUrl?: string) => {
    const target = (rawUrl ?? addressInput).trim()
    if (!target) return
    navigateBrowser(target, false)
  }

  const handleReloadOrStop = () => {
    if (isElectron && webviewRef.current) {
      if (loading) {
        webviewRef.current.stop()
        setLoading(false)
      } else {
        setLoadError(null)
        webviewRef.current.reload()
      }
    } else {
      setIframeKey((k) => k + 1)
    }
  }

  const handleToggleDevTools = () => {
    const wv = webviewRef.current
    if (!wv) return
    try {
      if (wv.isDevToolsOpened()) {
        wv.closeDevTools()
      } else {
        wv.openDevTools()
      }
    } catch {
      // ignore if webview not attached yet
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Browser Address Bar */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2.5 py-2 select-none">
        <button
          type="button"
          disabled={!canGoBack}
          onClick={() => webviewRef.current?.goBack()}
          title="后退"
          aria-label="后退"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-35"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={!canGoForward}
          onClick={() => webviewRef.current?.goForward()}
          title="前进"
          aria-label="前进"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-35"
        >
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={handleReloadOrStop}
          title={loading ? '停止加载' : '刷新页面'}
          aria-label={loading ? '停止加载' : '刷新页面'}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
        >
          {loading ? (
            <X className="h-3.5 w-3.5" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
        </button>

        {/* Address Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            handleGo()
          }}
          className="relative flex min-w-0 flex-1 items-center"
        >
          <Globe className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
          <input
            type="text"
            value={addressInput}
            onChange={(e) => setAddressInput(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            placeholder="输入网址或本地端口，如 localhost:5173"
            aria-label="浏览器地址栏"
            className="h-7 w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-3 font-mono text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--border-strong)] focus:bg-[var(--bg-canvas)] focus:outline-none"
          />
        </form>

        {isElectron && (
          <button
            type="button"
            onClick={handleToggleDevTools}
            title="打开/关闭页面 DevTools"
            aria-label="打开/关闭页面 DevTools"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <Code2 className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => void openExternalLink(currentUrl)}
          title="在系统默认浏览器中打开"
          aria-label="在系统默认浏览器中打开"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Quick Bookmarks Strip */}
      <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 select-none">
        {QUICK_BOOKMARKS.map((bm) => (
          <button
            key={bm.url}
            type="button"
            onClick={() => handleGo(bm.url)}
            className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[11px] transition-colors ${
              currentUrl.startsWith(bm.url)
                ? 'border-[var(--border-strong)] bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {bm.label}
          </button>
        ))}
      </div>

      {/* Loading Progress Bar */}
      {loading && (
        <div className="h-0.5 w-full shrink-0 overflow-hidden bg-[var(--bg-surface)]">
          <div className="h-full w-1/2 animate-pulse bg-sky-500" />
        </div>
      )}

      {/* Remote Debugging Banner (matches Chrome/Edge debugger infobar UX) */}
      {isRemoteDebugging && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/12 px-3 py-1.5 text-[11.5px] text-amber-700 dark:text-amber-300 select-none">
          <div className="flex items-center gap-1.5 min-w-0">
            <Bug className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate font-medium">
              “Pi Browser Control”正在远程调试此内置浏览器
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              const api = getDesktopAPI()
              if (api) {
                void api.plugin
                  .invoke('pi-browser-control', 'detachAll', { browser: 'builtin' })
                  .catch(() => {})
              }
              setIsRemoteDebugging(false)
            }}
            className="shrink-0 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium hover:bg-amber-500/25"
          >
            停止调试
          </button>
        </div>
      )}

      {/* Webview / Fallback Iframe */}
      <div className="relative min-h-0 flex-1 bg-white">
        {loadError && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-[var(--bg-canvas)] p-6 text-center">
            <Globe className="h-7 w-7 text-[var(--text-muted)] opacity-50" />
            <p className="text-sm font-medium text-[var(--text-primary)]">
              无法访问页面
            </p>
            <p className="max-w-xs font-mono text-xs text-[var(--text-muted)]">
              {currentUrl}
            </p>
            <p className="text-xs text-rose-400">{loadError}</p>
            <button
              type="button"
              onClick={handleReloadOrStop}
              className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>重新加载</span>
            </button>
          </div>
        )}

        {isElectron ? (
          <webview
            ref={(el: unknown) => {
              webviewRef.current = el as ElectronWebViewElement | null
            }}
            src={currentUrl}
            allowpopups={true}
            className="h-full w-full"
            style={{ width: '100%', height: '100%', display: 'flex' }}
          />
        ) : (
          <div className="flex h-full flex-col">
            <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-1 text-[11px] text-[var(--text-muted)]">
              Web 预览模式使用 iframe（部分站点可能禁止嵌入）；Electron 桌面端使用原生 Chromium Webview 无此限制。
            </div>
            <iframe
              key={`${currentUrl}-${iframeKey}`}
              src={currentUrl}
              title="内置浏览器"
              className="h-full w-full flex-1 border-0"
            />
          </div>
        )}
      </div>
    </div>
  )
}
