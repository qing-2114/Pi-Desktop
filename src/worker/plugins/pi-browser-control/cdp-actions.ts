import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

export interface CdpAdapter {
  send<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number
  ): Promise<T>
}

export interface ElementRefMap {
  byRef: Map<string, { backendDOMNodeId: number; role: string; name: string }>
  capturedAt: number
}

interface RawAXValue {
  type?: string
  value?: unknown
}

interface RawAXProperty {
  name: string
  value?: RawAXValue
}

interface RawAXNode {
  nodeId: string
  ignored?: boolean
  role?: RawAXValue
  name?: RawAXValue
  description?: RawAXValue
  value?: RawAXValue
  properties?: RawAXProperty[]
  childIds?: string[]
  backendDOMNodeId?: number
}

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'option',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'slider',
  'spinbutton',
  'treeitem',
  'gridcell',
  'row',
  'summary'
])

const STRUCTURAL_ROLES = new Set([
  'RootWebArea',
  'document',
  'main',
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'region',
  'form',
  'search',
  'dialog',
  'alertdialog',
  'alert',
  'heading',
  'list',
  'listitem',
  'table',
  'tablist',
  'tabpanel',
  'menu',
  'menubar',
  'toolbar',
  'article',
  'section',
  'img',
  'figure',
  'status'
])

const SKIP_ROLES = new Set([
  'InlineTextBox',
  'LineBreak',
  'none',
  'presentation',
  'IframePresentational'
])

function cleanInlineText(raw: unknown, maxLen = 140): string {
  if (raw === undefined || raw === null) return ''
  const s = String(raw).replace(/\s+/g, ' ').trim()
  if (!s) return ''
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s
}

function getAxProp(node: RawAXNode, propName: string): unknown {
  if (!Array.isArray(node.properties)) return undefined
  const found = node.properties.find((p) => p.name === propName)
  return found?.value?.value
}

export async function getPageMeta(
  cdp: CdpAdapter
): Promise<{ title: string; url: string }> {
  try {
    const res = await cdp.send<{
      result?: { value?: { title?: string; url?: string } }
    }>(
      'Runtime.evaluate',
      {
        expression: '({ title: document.title || "", url: location.href || "" })',
        returnByValue: true
      },
      5000
    )
    const val = res?.result?.value
    if (val) {
      return {
        title: String(val.title ?? ''),
        url: String(val.url ?? '')
      }
    }
  } catch {
    // ignore
  }
  return { title: '', url: '' }
}

export async function buildAccessibilitySnapshot(
  cdp: CdpAdapter,
  opts?: {
    interactiveOnly?: boolean
    maxChars?: number
    maxDepth?: number
  }
): Promise<{
  title: string
  url: string
  snapshotText: string
  refMap: ElementRefMap
  refCount: number
  truncated: boolean
}> {
  const interactiveOnly = Boolean(opts?.interactiveOnly)
  const maxChars = Math.max(2000, Math.min(opts?.maxChars ?? 16000, 48000))
  const maxDepth = Math.max(4, Math.min(opts?.maxDepth ?? 14, 30))

  const meta = await getPageMeta(cdp)
  const refMap: ElementRefMap = {
    byRef: new Map(),
    capturedAt: Date.now()
  }

  let axNodes: RawAXNode[] = []
  try {
    await cdp.send('Accessibility.enable', {}, 4000).catch(() => {})
    const tree = await cdp.send<{ nodes?: RawAXNode[] }>(
      'Accessibility.getFullAXTree',
      {},
      12000
    )
    if (Array.isArray(tree?.nodes)) {
      axNodes = tree.nodes
    }
  } catch {
    axNodes = []
  }

  if (axNodes.length > 0) {
    const nodeById = new Map<string, RawAXNode>()
    for (const n of axNodes) {
      nodeById.set(n.nodeId, n)
    }

    const root =
      axNodes.find((n) => n.role?.value === 'RootWebArea') ?? axNodes[0]

    const lines: string[] = []
    let totalChars = 0
    let truncated = false
    let refSeq = 0

    const pushLine = (line: string): boolean => {
      if (totalChars + line.length + 1 > maxChars) {
        truncated = true
        return false
      }
      lines.push(line)
      totalChars += line.length + 1
      return true
    }

    const visit = (nodeId: string, depth: number): void => {
      if (truncated || depth > maxDepth) return
      const node = nodeById.get(nodeId)
      if (!node) return

      const role = String(node.role?.value ?? '')
      const name = cleanInlineText(node.name?.value, 140)
      const val = cleanInlineText(node.value?.value, 100)
      const isInteractive = INTERACTIVE_ROLES.has(role)
      const isStructural = STRUCTURAL_ROLES.has(role)
      const isText = role === 'StaticText'
      const ignored = Boolean(node.ignored) || SKIP_ROLES.has(role)

      let rendered = false
      let nextDepth = depth

      if (!ignored) {
        const shouldRender = interactiveOnly
          ? isInteractive
          : isInteractive ||
            (isText && Boolean(name)) ||
            (isStructural && (Boolean(name) || role === 'main' || role === 'navigation' || role === 'form' || role === 'dialog')) ||
            (role === 'heading' && Boolean(name))

        if (shouldRender && role !== 'RootWebArea') {
          let refToken = ''
          if (node.backendDOMNodeId && (isInteractive || role === 'heading' || role === 'img')) {
            const ref = `e${++refSeq}`
            refMap.byRef.set(ref, {
              backendDOMNodeId: node.backendDOMNodeId,
              role,
              name: name || val
            })
            refToken = ` [ref=${ref}]`
          }

          const attrs: string[] = []
          const level = getAxProp(node, 'level')
          if (typeof level === 'number') attrs.push(`level=${level}`)
          if (getAxProp(node, 'focused') === true) attrs.push('focused')
          if (getAxProp(node, 'disabled') === true) attrs.push('disabled')
          if (getAxProp(node, 'checked') === 'true' || getAxProp(node, 'checked') === true) {
            attrs.push('checked')
          }
          if (getAxProp(node, 'selected') === true) attrs.push('selected')
          if (getAxProp(node, 'expanded') === true) attrs.push('expanded')
          if (val && val !== name) attrs.push(`value=${JSON.stringify(val)}`)

          const indent = '  '.repeat(Math.min(depth, 10))
          const namePart = name ? ` ${JSON.stringify(name)}` : ''
          const attrPart = attrs.length > 0 ? ` (${attrs.join(', ')})` : ''
          const label = isText ? `text: ${JSON.stringify(name)}` : `${role}${namePart}${refToken}${attrPart}`

          if (!pushLine(`${indent}- ${label}`)) return
          rendered = true
          nextDepth = depth + 1
        }
      }

      // For interactive controls like link/button that already show their text name,
      // skip redundant child StaticText nodes with identical text.
      const children = node.childIds ?? []
      for (const childId of children) {
        if (truncated) break
        const child = nodeById.get(childId)
        if (
          rendered &&
          isInteractive &&
          child &&
          child.role?.value === 'StaticText' &&
          cleanInlineText(child.name?.value, 140) === name
        ) {
          continue
        }
        visit(childId, nextDepth)
      }
    }

    if (root) {
      visit(root.nodeId, 0)
    }

    if (lines.length > 0) {
      const header = `Page: ${meta.title || '(无标题)'}\nURL: ${meta.url}\nElements with refs: ${refSeq}\n`
      const suffix = truncated ? '\n... (快照已截断，可使用 interactiveOnly: true 或 browser_inspect 提取指定区域)' : ''
      return {
        title: meta.title,
        url: meta.url,
        snapshotText: `${header}\n${lines.join('\n')}${suffix}`,
        refMap,
        refCount: refSeq,
        truncated
      }
    }
  }

  // Fallback: DOM interactive summary when Accessibility tree is unavailable
  const fallbackRes = await cdp.send<{
    result?: { value?: string }
  }>(
    'Runtime.evaluate',
    {
      expression: `(() => {
        const els = Array.from(document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="link"],[role="textbox"]'));
        const lines = [];
        for (const el of els.slice(0, 120)) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          const tag = el.tagName.toLowerCase();
          const txt = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
          const id = el.id ? '#' + el.id : '';
          lines.push('- ' + tag + id + (txt ? ' ' + JSON.stringify(txt) : ''));
        }
        return lines.join('\\n') || (document.body?.innerText || '').slice(0, 3000);
      })()`,
      returnByValue: true
    },
    8000
  )

  const body = String(fallbackRes?.result?.value ?? '(空白页面)')
  return {
    title: meta.title,
    url: meta.url,
    snapshotText: `Page: ${meta.title || '(无标题)'}\nURL: ${meta.url}\n(DOM 回退视图)\n\n${body.slice(0, maxChars)}`,
    refMap,
    refCount: 0,
    truncated: body.length > maxChars
  }
}

function normalizeRefInput(raw?: string): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  const bracketMatch = /\[?ref=(e\d+)\]?/i.exec(trimmed)
  if (bracketMatch) return bracketMatch[1].toLowerCase()
  return trimmed.toLowerCase()
}

interface ResolvedTargetElement {
  objectId: string
  x: number
  y: number
  tagName: string
  description: string
}

async function resolveTargetElement(
  cdp: CdpAdapter,
  refMap: ElementRefMap | undefined,
  ref?: string,
  selector?: string
): Promise<ResolvedTargetElement> {
  let objectId: string | undefined
  let label = ''

  const cleanRef = normalizeRefInput(ref)
  if (cleanRef) {
    const entry = refMap?.byRef.get(cleanRef)
    if (!entry) {
      throw new Error(
        `未找到元素引用 [${cleanRef}]，请先调用 browser_snapshot 获取最新页面快照后再操作。`
      )
    }
    const resolved = await cdp.send<{ object?: { objectId?: string } }>(
      'DOM.resolveNode',
      { backendNodeId: entry.backendDOMNodeId },
      8000
    )
    objectId = resolved?.object?.objectId
    label = `${entry.role}${entry.name ? ` "${entry.name}"` : ''} [${cleanRef}]`
    if (!objectId) {
      throw new Error(`元素 [${cleanRef}] 已从 DOM 中失效，请重新获取 browser_snapshot。`)
    }
  } else if (selector && selector.trim()) {
    const sel = selector.trim()
    const evalRes = await cdp.send<{
      result?: { objectId?: string; subtype?: string; type?: string }
      exceptionDetails?: { text?: string }
    }>(
      'Runtime.evaluate',
      {
        expression: `document.querySelector(${JSON.stringify(sel)})`,
        returnByValue: false
      },
      8000
    )
    if (evalRes?.exceptionDetails) {
      throw new Error(`选择器语法错误 (${sel}): ${evalRes.exceptionDetails.text ?? ''}`)
    }
    objectId = evalRes?.result?.objectId
    label = `selector "${sel}"`
    if (!objectId || evalRes?.result?.subtype === 'null') {
      throw new Error(`未找到匹配选择器 "${sel}" 的页面元素。`)
    }
  } else {
    throw new Error('请提供元素引用 ref（来自 browser_snapshot）或 CSS 选择器 selector。')
  }

  const boxRes = await cdp.send<{
    result?: {
      value?: {
        ok: boolean
        x: number
        y: number
        width: number
        height: number
        tagName: string
      }
    }
  }>(
    'Runtime.callFunctionOn',
    {
      objectId,
      functionDeclaration: `function() {
        const el = this.nodeType === 1 ? this : this.parentElement;
        if (!el) return { ok: false, x: 0, y: 0, width: 0, height: 0, tagName: '' };
        try {
          el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        } catch {}
        const rect = el.getBoundingClientRect();
        return {
          ok: rect.width > 0 && rect.height > 0,
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          width: rect.width,
          height: rect.height,
          tagName: (el.tagName || '').toLowerCase()
        };
      }`,
      returnByValue: true
    },
    8000
  )

  const box = boxRes?.result?.value
  if (!box || !box.ok) {
    throw new Error(`目标元素 (${label}) 当前不可见或宽高为 0，无法计算点击坐标。`)
  }

  return {
    objectId,
    x: Math.round(box.x * 10) / 10,
    y: Math.round(box.y * 10) / 10,
    tagName: box.tagName,
    description: label
  }
}

export async function performClick(
  cdp: CdpAdapter,
  refMap: ElementRefMap | undefined,
  opts: {
    ref?: string
    selector?: string
    x?: number
    y?: number
    button?: 'left' | 'right' | 'middle'
    clickCount?: number
  }
): Promise<string> {
  let x = opts.x
  let y = opts.y
  let desc = ''

  if (opts.ref || opts.selector) {
    const resolved = await resolveTargetElement(cdp, refMap, opts.ref, opts.selector)
    x = resolved.x
    y = resolved.y
    desc = resolved.description
  } else if (typeof x === 'number' && typeof y === 'number') {
    desc = `坐标 (${x}, ${y})`
  } else {
    throw new Error('点击操作需要提供 ref、selector 或 (x, y) 坐标。')
  }

  const button = opts.button ?? 'left'
  const buttonsMask = button === 'right' ? 2 : button === 'middle' ? 4 : 1
  const clickCount = opts.clickCount ?? 1

  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    button: 'none',
    buttons: 0
  })

  for (let i = 1; i <= clickCount; i++) {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button,
      buttons: buttonsMask,
      clickCount: i
    })
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button,
      buttons: 0,
      clickCount: i
    })
  }

  await new Promise((r) => setTimeout(r, 150))
  return `已${clickCount === 2 ? '双击' : button === 'right' ? '右键点击' : '点击'} ${desc} (${x}, ${y})`
}

export async function performHover(
  cdp: CdpAdapter,
  refMap: ElementRefMap | undefined,
  opts: { ref?: string; selector?: string; x?: number; y?: number }
): Promise<string> {
  let x = opts.x
  let y = opts.y
  let desc = ''
  if (opts.ref || opts.selector) {
    const resolved = await resolveTargetElement(cdp, refMap, opts.ref, opts.selector)
    x = resolved.x
    y = resolved.y
    desc = resolved.description
  } else if (typeof x === 'number' && typeof y === 'number') {
    desc = `坐标 (${x}, ${y})`
  } else {
    throw new Error('悬停操作需要提供 ref、selector 或 (x, y) 坐标。')
  }

  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    button: 'none',
    buttons: 0
  })
  return `已悬停到 ${desc} (${x}, ${y})`
}

const SPECIAL_KEYS: Record<
  string,
  { key: string; code: string; keyCode: number; text?: string }
> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 }
}

export async function performPressKey(
  cdp: CdpAdapter,
  keyCombo: string
): Promise<string> {
  const parts = keyCombo
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length === 0) throw new Error('请指定按键名称，如 Enter、Escape、Control+a')

  let modifiers = 0
  const mainRaw = parts[parts.length - 1]
  for (const mod of parts.slice(0, -1)) {
    const m = mod.toLowerCase()
    if (m === 'alt') modifiers |= 1
    else if (m === 'control' || m === 'ctrl') modifiers |= 2
    else if (m === 'meta' || m === 'cmd' || m === 'command') modifiers |= 4
    else if (m === 'shift') modifiers |= 8
  }

  const lower = mainRaw.toLowerCase()
  const special = SPECIAL_KEYS[lower]
  const key = special ? special.key : mainRaw
  const code = special
    ? special.code
    : mainRaw.length === 1 && /[a-z]/i.test(mainRaw)
      ? `Key${mainRaw.toUpperCase()}`
      : mainRaw.length === 1 && /[0-9]/.test(mainRaw)
        ? `Digit${mainRaw}`
        : mainRaw
  const keyCode = special
    ? special.keyCode
    : mainRaw.length === 1
      ? mainRaw.toUpperCase().charCodeAt(0)
      : 0
  const text =
    modifiers === 0
      ? special?.text ?? (mainRaw.length === 1 ? mainRaw : undefined)
      : undefined

  await cdp.send('Input.dispatchKeyEvent', {
    type: text ? 'keyDown' : 'rawKeyDown',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
    modifiers,
    ...(text ? { text, unmodifiedText: text } : {})
  })
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
    modifiers
  })

  return `已按下按键：${keyCombo}`
}

export async function performFillOrType(
  cdp: CdpAdapter,
  refMap: ElementRefMap | undefined,
  opts: {
    ref?: string
    selector?: string
    text: string
    clear?: boolean
    submit?: boolean
  }
): Promise<string> {
  const text = opts.text ?? ''
  let desc = '当前焦点元素'

  if (opts.ref || opts.selector) {
    const resolved = await resolveTargetElement(cdp, refMap, opts.ref, opts.selector)
    desc = resolved.description

    // Click to focus natively
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: resolved.x,
      y: resolved.y,
      button: 'left',
      buttons: 1,
      clickCount: 1
    })
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: resolved.x,
      y: resolved.y,
      button: 'left',
      buttons: 0,
      clickCount: 1
    })

    // Ensure DOM focus & clear if requested
    await cdp.send('Runtime.callFunctionOn', {
      objectId: resolved.objectId,
      functionDeclaration: `function(shouldClear) {
        const el = this.nodeType === 1 ? this : this.parentElement;
        if (!el) return;
        if (typeof el.focus === 'function') el.focus();
        if (shouldClear) {
          if ('value' in el && typeof el.value === 'string') {
            const proto = el.tagName === 'TEXTAREA'
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, '');
            else el.value = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
          } else if (el.isContentEditable) {
            el.textContent = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
      }`,
      arguments: [{ value: Boolean(opts.clear) }],
      returnByValue: true
    })
  } else if (opts.clear) {
    await performPressKey(cdp, process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
    await performPressKey(cdp, 'Backspace')
  }

  if (text.length > 0) {
    await cdp.send('Input.insertText', { text })
  }

  if (opts.submit) {
    await performPressKey(cdp, 'Enter')
  }

  return `已向 ${desc} ${opts.clear ? '填充' : '输入'} ${text.length} 个字符${opts.submit ? '并按 Enter 提交' : ''}`
}

export async function performSelectOption(
  cdp: CdpAdapter,
  refMap: ElementRefMap | undefined,
  opts: {
    ref?: string
    selector?: string
    value: string
  }
): Promise<string> {
  const resolved = await resolveTargetElement(cdp, refMap, opts.ref, opts.selector)
  const res = await cdp.send<{
    result?: { value?: { ok: boolean; selectedLabel?: string; error?: string } }
  }>('Runtime.callFunctionOn', {
    objectId: resolved.objectId,
    functionDeclaration: `function(targetVal) {
      const el = this.nodeType === 1 ? this : this.parentElement;
      if (!el || el.tagName !== 'SELECT') {
        return { ok: false, error: '目标元素不是 <select> 下拉框' };
      }
      const options = Array.from(el.options || []);
      const matched = options.find((o) => o.value === targetVal || o.text.trim() === targetVal);
      if (!matched) {
        return { ok: false, error: '未找到匹配的选项: ' + targetVal };
      }
      el.value = matched.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, selectedLabel: matched.text.trim() || matched.value };
    }`,
    arguments: [{ value: opts.value }],
    returnByValue: true
  })
  const out = res?.result?.value
  if (!out?.ok) {
    throw new Error(out?.error || '选择下拉选项失败')
  }
  return `已在 ${resolved.description} 中选择「${out.selectedLabel}」`
}

export async function performScroll(
  cdp: CdpAdapter,
  refMap: ElementRefMap | undefined,
  opts: {
    direction?: 'down' | 'up' | 'left' | 'right' | 'top' | 'bottom'
    amount?: number
    ref?: string
    selector?: string
  }
): Promise<string> {
  if (opts.ref || opts.selector) {
    const resolved = await resolveTargetElement(cdp, refMap, opts.ref, opts.selector)
    return `已滚动使 ${resolved.description} 进入可视区域`
  }

  const direction = opts.direction ?? 'down'
  const amount = Math.max(100, Math.min(opts.amount ?? 600, 5000))

  if (direction === 'top' || direction === 'bottom') {
    await cdp.send('Runtime.evaluate', {
      expression:
        direction === 'top'
          ? 'window.scrollTo({ top: 0, behavior: "instant" })'
          : 'window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })',
      returnByValue: true
    })
    return direction === 'top' ? '已滚动到页面顶部' : '已滚动到页面底部'
  }

  const deltaX = direction === 'right' ? amount : direction === 'left' ? -amount : 0
  const deltaY = direction === 'down' ? amount : direction === 'up' ? -amount : 0

  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x: 400,
    y: 400,
    deltaX,
    deltaY
  })
  await new Promise((r) => setTimeout(r, 120))
  return `已向 ${direction} 滚动 ${amount}px`
}

export async function performWaitFor(
  cdp: CdpAdapter,
  opts: {
    ms?: number
    selector?: string
    text?: string
    urlIncludes?: string
    timeoutMs?: number
    signal?: AbortSignal
  }
): Promise<string> {
  if (typeof opts.ms === 'number' && opts.ms > 0 && !opts.selector && !opts.text && !opts.urlIncludes) {
    const waitMs = Math.min(Math.max(50, Math.round(opts.ms)), 30000)
    await new Promise((r) => setTimeout(r, waitMs))
    return `已等待 ${waitMs}ms`
  }

  const timeoutMs = Math.min(Math.max(1000, opts.timeoutMs ?? 12000), 30000)
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    if (opts.signal?.aborted) {
      throw new Error('等待操作已中止')
    }
    const check = await cdp.send<{ result?: { value?: boolean } }>(
      'Runtime.evaluate',
      {
        expression: `(() => {
          const sel = ${JSON.stringify(opts.selector || '')};
          const txt = ${JSON.stringify(opts.text || '')};
          const urlPart = ${JSON.stringify(opts.urlIncludes || '')};
          if (sel) {
            const el = document.querySelector(sel);
            if (!el) return false;
            const r = el.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) return false;
          }
          if (txt && !(document.body?.innerText || '').includes(txt)) return false;
          if (urlPart && !location.href.includes(urlPart)) return false;
          return true;
        })()`,
        returnByValue: true
      },
      4000
    )
    if (check?.result?.value === true) {
      return `等待条件已满足（${opts.selector || opts.text || opts.urlIncludes || 'ready'}）`
    }
    await new Promise((r) => setTimeout(r, 300))
  }

  throw new Error(
    `等待超时 (${timeoutMs}ms)：条件未满足（${opts.selector || opts.text || opts.urlIncludes || ''}）`
  )
}

export async function performHandleDialog(
  cdp: CdpAdapter,
  accept: boolean,
  promptText?: string
): Promise<string> {
  await cdp.send('Page.handleJavaScriptDialog', {
    accept,
    ...(promptText !== undefined ? { promptText } : {})
  })
  return accept ? '已确认页面弹窗' : '已取消页面弹窗'
}

export async function capturePageScreenshot(
  cdp: CdpAdapter,
  opts: {
    fullPage?: boolean
    format?: 'jpeg' | 'png'
    quality?: number
    savePath?: string
    cwd?: string
  }
): Promise<{
  base64: string
  mimeType: string
  savedPath?: string
  bytes: number
}> {
  const format =
    opts.format ??
    (opts.savePath && opts.savePath.toLowerCase().endsWith('.png') ? 'png' : 'jpeg')
  const quality = format === 'jpeg' ? Math.max(40, Math.min(opts.quality ?? 82, 100)) : undefined

  const res = await cdp.send<{ data?: string }>(
    'Page.captureScreenshot',
    {
      format,
      ...(quality !== undefined ? { quality } : {}),
      ...(opts.fullPage ? { captureBeyondViewport: true } : {})
    },
    20000
  )

  const base64 = String(res?.data ?? '')
  if (!base64) {
    throw new Error('截图失败：浏览器未返回图像数据')
  }

  const buf = Buffer.from(base64, 'base64')
  let savedPath: string | undefined
  if (opts.savePath && opts.savePath.trim()) {
    const raw = opts.savePath.trim()
    savedPath = isAbsolute(raw) ? raw : resolve(opts.cwd || process.cwd(), raw)
    mkdirSync(dirname(savedPath), { recursive: true })
    writeFileSync(savedPath, buf)
  }

  return {
    base64,
    mimeType: format === 'png' ? 'image/png' : 'image/jpeg',
    savedPath,
    bytes: buf.length
  }
}

export async function evaluatePageScript(
  cdp: CdpAdapter,
  expression: string,
  timeoutMs = 15000
): Promise<{ valueText: string; isError?: boolean }> {
  const trimmed = expression.trim()
  if (!trimmed) throw new Error('请提供要执行的 JavaScript 表达式')

  // Wrap in async IIFE when expression contains top-level await or statements
  const wrapped =
    /\bawait\b/.test(trimmed) && !/^\s*\(?\s*async\b/.test(trimmed)
      ? `(async () => { return (${trimmed}); })()`
      : trimmed

  const res = await cdp.send<{
    result?: {
      type?: string
      subtype?: string
      value?: unknown
      description?: string
    }
    exceptionDetails?: {
      text?: string
      exception?: { description?: string; value?: unknown }
    }
  }>(
    'Runtime.evaluate',
    {
      expression: wrapped,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true
    },
    timeoutMs
  )

  if (res?.exceptionDetails) {
    const errText =
      res.exceptionDetails.exception?.description ||
      res.exceptionDetails.text ||
      'JavaScript 执行异常'
    return { valueText: errText, isError: true }
  }

  const r = res?.result
  if (!r) return { valueText: 'undefined' }
  if (r.value !== undefined) {
    const text =
      typeof r.value === 'string' ? r.value : JSON.stringify(r.value, null, 2)
    return {
      valueText: text.length > 16000 ? `${text.slice(0, 16000)}\n... (输出已截断)` : text
    }
  }
  return { valueText: r.description ?? r.type ?? 'undefined' }
}

export async function extractPageText(
  cdp: CdpAdapter,
  selector?: string,
  maxChars = 12000
): Promise<{ title: string; url: string; text: string; links: Array<{ text: string; href: string }> }> {
  const res = await cdp.send<{
    result?: {
      value?: {
        title: string
        url: string
        text: string
        links: Array<{ text: string; href: string }>
      }
    }
  }>(
    'Runtime.evaluate',
    {
      expression: `(() => {
        const root = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : 'document.body'} || document.documentElement;
        const text = (root?.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, ${Math.min(maxChars, 30000)});
        const links = Array.from((root || document).querySelectorAll('a[href]'))
          .slice(0, 60)
          .map((a) => ({
            text: (a.innerText || a.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
            href: a.href || ''
          }))
          .filter((l) => l.href && /^https?:/i.test(l.href));
        return { title: document.title || '', url: location.href || '', text, links };
      })()`,
      returnByValue: true
    },
    10000
  )

  return (
    res?.result?.value ?? {
      title: '',
      url: '',
      text: '',
      links: []
    }
  )
}
