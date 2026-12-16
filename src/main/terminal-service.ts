import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { BrowserWindow } from 'electron'
import type { TerminalEvent, TerminalSessionInfo } from '../shared/protocol'

interface ManagedTerminal {
  info: TerminalSessionInfo
  child: ChildProcessWithoutNullStreams
}

class TerminalService {
  private sessions = new Map<string, ManagedTerminal>()
  private seq = 0

  private broadcast(event: TerminalEvent): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('pi-desktop:terminal:event', event)
      }
    }
  }

  create(opts?: { cwd?: string; title?: string }): TerminalSessionInfo {
    const id = `term-${++this.seq}-${Date.now().toString(36)}`
    const resolvedCwd =
      opts?.cwd && existsSync(opts.cwd) ? opts.cwd : process.cwd()

    const isWin = process.platform === 'win32'
    const shellBin = isWin
      ? 'powershell.exe'
      : process.env.SHELL || '/bin/bash'
    const shellArgs = isWin
      ? [
          '-NoLogo',
          '-NoExit',
          '-Command',
          '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8'
        ]
      : ['-i']

    const child = spawn(shellBin, shellArgs, {
      cwd: resolvedCwd,
      stdio: 'pipe',
      windowsHide: true,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        FORCE_COLOR: '1'
      }
    })

    const info: TerminalSessionInfo = {
      id,
      title: opts?.title || (isWin ? `PowerShell ${this.seq}` : `Shell ${this.seq}`),
      cwd: resolvedCwd,
      shell: isWin ? 'powershell' : shellBin.split('/').pop() || 'shell',
      alive: true
    }

    const entry: ManagedTerminal = { info, child }
    this.sessions.set(id, entry)

    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf-8')
      if (text) {
        this.broadcast({ type: 'terminal.data', terminalId: id, data: text })
      }
    }

    child.stdout.on('data', onData)
    child.stderr.on('data', onData)

    child.on('error', (err) => {
      this.broadcast({
        type: 'terminal.data',
        terminalId: id,
        data: `\r\n[Terminal error] ${err.message}\r\n`
      })
    })

    child.on('exit', (code) => {
      entry.info.alive = false
      this.broadcast({ type: 'terminal.exit', terminalId: id, code })
    })

    return { ...info }
  }

  write(terminalId: string, data: string): void {
    const entry = this.sessions.get(terminalId)
    if (!entry || !entry.info.alive) return
    try {
      entry.child.stdin.write(data)
    } catch {
      // ignore closed pipe
    }
  }

  interrupt(terminalId: string): void {
    const entry = this.sessions.get(terminalId)
    if (!entry || !entry.info.alive) return
    if (process.platform === 'win32') {
      try {
        entry.child.stdin.write('\x03\r\n')
      } catch {
        // ignore
      }
    } else {
      try {
        entry.child.kill('SIGINT')
      } catch {
        // ignore
      }
    }
  }

  async kill(terminalId: string): Promise<void> {
    const entry = this.sessions.get(terminalId)
    if (!entry) return
    this.sessions.delete(terminalId)
    entry.info.alive = false
    const pid = entry.child.pid
    try {
      entry.child.kill()
    } catch {
      // ignore
    }
    if (process.platform === 'win32' && pid) {
      await new Promise<void>((resolve) => {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => {
          resolve()
        })
      })
    }
  }

  list(): TerminalSessionInfo[] {
    return Array.from(this.sessions.values()).map((e) => ({ ...e.info }))
  }

  async disposeAll(): Promise<void> {
    const ids = Array.from(this.sessions.keys())
    await Promise.all(ids.map((id) => this.kill(id)))
  }
}

export const terminalService = new TerminalService()
