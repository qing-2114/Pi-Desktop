import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { Duplex } from 'node:stream'

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024 // 32 MB for full-page screenshots

export interface MinimalWsClient {
  readonly id: string
  readonly url: string
  readonly isOpen: boolean
  sendText(text: string): void
  ping(): void
  close(code?: number, reason?: string): void
  onMessage(handler: (text: string) => void): void
  onClose(handler: (code: number, reason: string) => void): void
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length
  let header: Buffer
  if (len < 126) {
    header = Buffer.alloc(2)
    header[0] = 0x80 | (opcode & 0x0f)
    header[1] = len
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | (opcode & 0x0f)
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | (opcode & 0x0f)
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payload])
}

class SocketWsClient implements MinimalWsClient {
  private closed = false
  private buffer: Buffer = Buffer.alloc(0)
  private fragmentedOpcode: number | null = null
  private fragmentedChunks: Buffer[] = []
  private messageHandlers = new Set<(text: string) => void>()
  private closeHandlers = new Set<(code: number, reason: string) => void>()

  constructor(
    public readonly id: string,
    public readonly url: string,
    private readonly socket: Duplex
  ) {
    socket.on('data', (chunk: Buffer) => {
      this.onData(chunk)
    })
    socket.on('error', () => {
      this.finishClose(1006, 'Socket error')
    })
    socket.on('close', () => {
      this.finishClose(1006, 'Socket closed')
    })
  }

  get isOpen(): boolean {
    return !this.closed && !this.socket.destroyed
  }

  onMessage(handler: (text: string) => void): void {
    this.messageHandlers.add(handler)
  }

  onClose(handler: (code: number, reason: string) => void): void {
    this.closeHandlers.add(handler)
  }

  sendText(text: string): void {
    if (!this.isOpen) return
    try {
      const payload = Buffer.from(text, 'utf-8')
      this.socket.write(encodeWsFrame(0x1, payload))
    } catch {
      this.finishClose(1006, 'Write failed')
    }
  }

  ping(): void {
    if (!this.isOpen) return
    try {
      this.socket.write(encodeWsFrame(0x9, Buffer.alloc(0)))
    } catch {
      // ignore
    }
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return
    try {
      const reasonBuf = Buffer.from(reason, 'utf-8')
      const payload = Buffer.alloc(2 + reasonBuf.length)
      payload.writeUInt16BE(code, 0)
      reasonBuf.copy(payload, 2)
      this.socket.write(encodeWsFrame(0x8, payload))
      this.socket.end()
    } catch {
      // ignore
    }
    this.finishClose(code, reason)
  }

  private finishClose(code: number, reason: string): void {
    if (this.closed) return
    this.closed = true
    this.buffer = Buffer.alloc(0)
    this.fragmentedChunks = []
    for (const h of Array.from(this.closeHandlers)) {
      try {
        h(code, reason)
      } catch {
        // ignore
      }
    }
    this.closeHandlers.clear()
    this.messageHandlers.clear()
  }

  private onData(chunk: Buffer): void {
    if (this.closed) return
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0]
      const b1 = this.buffer[1]
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let payloadLen = b1 & 0x7f
      let offset = 2

      if (payloadLen === 126) {
        if (this.buffer.length < offset + 2) return
        payloadLen = this.buffer.readUInt16BE(offset)
        offset += 2
      } else if (payloadLen === 127) {
        if (this.buffer.length < offset + 8) return
        const bigLen = this.buffer.readBigUInt64BE(offset)
        if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
          this.close(1009, 'Message too large')
          return
        }
        payloadLen = Number(bigLen)
        offset += 8
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.close(1009, 'Message too large')
        return
      }

      const maskLen = masked ? 4 : 0
      if (this.buffer.length < offset + maskLen + payloadLen) return

      let maskKey: Buffer | null = null
      if (masked) {
        maskKey = this.buffer.subarray(offset, offset + 4)
        offset += 4
      }

      const payload = Buffer.from(this.buffer.subarray(offset, offset + payloadLen))
      this.buffer = this.buffer.subarray(offset + payloadLen)

      if (maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3]
        }
      }

      if (opcode === 0x8) {
        // Close
        const closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1000
        const closeReason = payload.length > 2 ? payload.subarray(2).toString('utf-8') : ''
        this.close(closeCode, closeReason)
        return
      }

      if (opcode === 0x9) {
        // Ping -> Pong
        if (this.isOpen) {
          try {
            this.socket.write(encodeWsFrame(0xa, payload))
          } catch {
            // ignore
          }
        }
        continue
      }

      if (opcode === 0xa) {
        // Pong
        continue
      }

      if (opcode === 0x0) {
        // Continuation
        if (this.fragmentedOpcode === null) continue
        this.fragmentedChunks.push(payload)
        if (fin) {
          const full = Buffer.concat(this.fragmentedChunks)
          const origOpcode = this.fragmentedOpcode
          this.fragmentedOpcode = null
          this.fragmentedChunks = []
          if (origOpcode === 0x1) {
            this.dispatchText(full.toString('utf-8'))
          }
        }
        continue
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (!fin) {
          this.fragmentedOpcode = opcode
          this.fragmentedChunks = [payload]
        } else if (opcode === 0x1) {
          this.dispatchText(payload.toString('utf-8'))
        }
      }
    }
  }

  private dispatchText(text: string): void {
    for (const h of Array.from(this.messageHandlers)) {
      try {
        h(text)
      } catch {
        // ignore
      }
    }
  }
}

export interface LoopbackWsServerOptions {
  host?: string
  port: number
  validateConnection?: (req: IncomingMessage) => { ok: boolean; closeCode?: number; reason?: string }
  onConnection: (client: MinimalWsClient, req: IncomingMessage) => void
  onHealthRequest?: () => Record<string, unknown>
}

export class LoopbackWsServer {
  private server: Server | null = null
  private clients = new Set<SocketWsClient>()
  private seq = 0
  private listeningPort = 0

  get isListening(): boolean {
    return Boolean(this.server?.listening)
  }

  get port(): number {
    return this.listeningPort
  }

  async start(opts: LoopbackWsServerOptions): Promise<void> {
    await this.stop()

    const host = opts.host ?? '127.0.0.1'
    const server = createServer((req, res) => {
      if (req.url && req.url.startsWith('/health')) {
        const body = JSON.stringify({
          ok: true,
          plugin: 'pi-browser-control',
          ...(opts.onHealthRequest ? opts.onHealthRequest() : {})
        })
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*'
        })
        res.end(body)
        return
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Pi Browser Control Bridge')
    })

    server.on('upgrade', (req, socket) => {
      const wsKey = req.headers['sec-websocket-key']
      if (!wsKey || typeof wsKey !== 'string') {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n')
        socket.destroy()
        return
      }

      const accept = createHash('sha1')
        .update(`${wsKey}${WS_MAGIC_GUID}`)
        .digest('base64')

      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '\r\n'
        ].join('\r\n')
      )

      const client = new SocketWsClient(
        `ext-${++this.seq}-${Date.now()}`,
        req.url || '/',
        socket
      )

      if (opts.validateConnection) {
        const check = opts.validateConnection(req)
        if (!check.ok) {
          client.close(check.closeCode ?? 4001, check.reason ?? 'Unauthorized')
          return
        }
      }

      this.clients.add(client)
      client.onClose(() => {
        this.clients.delete(client)
      })
      opts.onConnection(client, req)
    })

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.removeListener('listening', onListening)
        reject(err)
      }
      const onListening = () => {
        server.removeListener('error', onError)
        this.server = server
        this.listeningPort = opts.port
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(opts.port, host)
    })
  }

  async stop(): Promise<void> {
    for (const c of Array.from(this.clients)) {
      c.close(1001, 'Server shutting down')
    }
    this.clients.clear()

    const srv = this.server
    this.server = null
    this.listeningPort = 0
    if (!srv) return

    await new Promise<void>((resolve) => {
      try {
        srv.close(() => resolve())
      } catch {
        resolve()
      }
    })
  }
}
