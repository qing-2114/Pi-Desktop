const browserMetaEl = document.getElementById('browserMeta')
const statusBadgeEl = document.getElementById('statusBadge')
const bridgeAddrEl = document.getElementById('bridgeAddr')
const attachedCountEl = document.getElementById('attachedCount')
const errorBoxEl = document.getElementById('errorBox')
const inputPort = document.getElementById('inputPort')
const inputToken = document.getElementById('inputToken')
const inputAutoConnect = document.getElementById('inputAutoConnect')
const btnReconnect = document.getElementById('btnReconnect')
const btnAttachActive = document.getElementById('btnAttachActive')
const btnDetachAll = document.getElementById('btnDetachAll')
const btnSave = document.getElementById('btnSave')

function showError(msg) {
  if (!msg) {
    errorBoxEl.classList.add('hidden')
    errorBoxEl.textContent = ''
  } else {
    errorBoxEl.classList.remove('hidden')
    errorBoxEl.textContent = msg
  }
}

async function refreshState() {
  try {
    const state = await chrome.runtime.sendMessage({ type: 'getState' })
    if (!state) return

    const browserLabel = state.browser === 'edge' ? 'Microsoft Edge' : 'Google Chrome'
    browserMetaEl.textContent = `${browserLabel} · ${state.browserVersion || ''} · v${state.extensionVersion || '1.0.0'}`
    bridgeAddrEl.textContent = `ws://127.0.0.1:${state.config?.bridgePort || 19222}`
    attachedCountEl.textContent = `${state.attachedTabCount || 0} / ${(state.tabs || []).length} 标签页`

    statusBadgeEl.className = 'badge'
    if (state.connectionState === 'connected') {
      statusBadgeEl.classList.add('badge-on')
      statusBadgeEl.textContent = '已连接'
    } else if (state.connectionState === 'connecting') {
      statusBadgeEl.classList.add('badge-connecting')
      statusBadgeEl.textContent = '连接中…'
    } else {
      statusBadgeEl.classList.add('badge-off')
      statusBadgeEl.textContent = '未连接'
    }

    if (document.activeElement !== inputPort) {
      inputPort.value = String(state.config?.bridgePort || 19222)
    }
    if (document.activeElement !== inputToken) {
      inputToken.value = state.config?.bridgeToken || ''
    }
    inputAutoConnect.checked = state.config?.autoConnect !== false

    showError(state.lastError || '')
  } catch (err) {
    showError(err?.message || '读取扩展状态失败')
  }
}

btnReconnect.addEventListener('click', async () => {
  showError('')
  await chrome.runtime.sendMessage({ type: 'reconnect' })
  setTimeout(refreshState, 350)
})

btnAttachActive.addEventListener('click', async () => {
  showError('')
  const res = await chrome.runtime.sendMessage({ type: 'attachActiveTab' })
  if (!res?.ok && res?.error) {
    showError(res.error)
  }
  setTimeout(refreshState, 250)
})

btnDetachAll.addEventListener('click', async () => {
  showError('')
  await chrome.runtime.sendMessage({ type: 'detachAll' })
  setTimeout(refreshState, 250)
})

btnSave.addEventListener('click', async () => {
  showError('')
  await chrome.runtime.sendMessage({
    type: 'saveConfig',
    bridgePort: Number(inputPort.value) || 19222,
    bridgeToken: inputToken.value || '',
    autoConnect: inputAutoConnect.checked
  })
  setTimeout(refreshState, 350)
})

void refreshState()
const poll = setInterval(() => void refreshState(), 2000)
window.addEventListener('unload', () => clearInterval(poll))
