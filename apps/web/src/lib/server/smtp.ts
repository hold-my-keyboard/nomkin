import net from 'node:net'
import tls from 'node:tls'
import { getSmtpConfig, type SmtpConfig } from './env'

function readSmtpResponse(socket: net.Socket | tls.TLSSocket): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error('SMTP timeout waiting for server response'))
    }, 10_000)

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      const lines = buffer.split('\r\n').filter(Boolean)
      const last = lines[lines.length - 1]
      if (last && /^\d{3}\s/.test(last)) {
        cleanup()
        resolve(buffer)
      }
    }
    const onError = (err: Error) => {
      cleanup()
      reject(err)
    }
    const cleanup = () => {
      clearTimeout(timeout)
      socket.off('data', onData)
      socket.off('error', onError)
    }

    socket.on('data', onData)
    socket.on('error', onError)
  })
}

async function sendCommand(socket: net.Socket | tls.TLSSocket, cmd: string): Promise<string> {
  socket.write(`${cmd}\r\n`)
  return readSmtpResponse(socket)
}

function assertCode(resp: string, allowedPrefixes: string[]): void {
  const ok = allowedPrefixes.some((p) => resp.trimStart().startsWith(p))
  if (!ok) {
    throw new Error(`SMTP error: ${resp.trim()}`)
  }
}

async function dispatchOverSmtp(
  cfg: SmtpConfig,
  msg: { to: string; subject: string; text: string },
): Promise<void> {
  const useImplicitTls = cfg.port === 465
  let socket: net.Socket | tls.TLSSocket = useImplicitTls
    ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
    : net.connect({ host: cfg.host, port: cfg.port })

  try {
    const greeting = await readSmtpResponse(socket)
    assertCode(greeting, ['220'])

    const ehlo = await sendCommand(socket, 'EHLO mealplan.local')
    assertCode(ehlo, ['250'])

    if (!useImplicitTls && ehlo.toUpperCase().includes('STARTTLS')) {
      const startTls = await sendCommand(socket, 'STARTTLS')
      assertCode(startTls, ['220'])
      socket = tls.connect({ socket, servername: cfg.host })
      const ehloTls = await sendCommand(socket, 'EHLO mealplan.local')
      assertCode(ehloTls, ['250'])
    }

    if (cfg.user && cfg.pass) {
      const auth = await sendCommand(socket, 'AUTH LOGIN')
      assertCode(auth, ['334'])
      const uResp = await sendCommand(socket, Buffer.from(cfg.user).toString('base64'))
      assertCode(uResp, ['334'])
      const pResp = await sendCommand(socket, Buffer.from(cfg.pass).toString('base64'))
      assertCode(pResp, ['235'])
    }

    assertCode(await sendCommand(socket, `MAIL FROM:<${cfg.from}>`), ['250'])
    assertCode(await sendCommand(socket, `RCPT TO:<${msg.to}>`), ['250', '251'])
    assertCode(await sendCommand(socket, 'DATA'), ['354'])

    const body = [
      `From: ${cfg.from}`,
      `To: ${msg.to}`,
      `Subject: ${msg.subject}`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      msg.text.replace(/^\./gm, '..'),
      '.',
    ].join('\r\n')

    assertCode(await sendCommand(socket, body), ['250'])
    await sendCommand(socket, 'QUIT').catch(() => {})
  } finally {
    socket.destroy()
  }
}

export async function sendInviteEmailIfConfigured(params: {
  to: string | null | undefined
  householdName: string
  inviterName: string
  inviteUrl: string
}): Promise<{ emailSent: boolean; emailNote: string }> {
  const cfg = getSmtpConfig()
  if (!cfg) {
    return {
      emailSent: false,
      emailNote: 'SMTP not configured — share the copyable invite link directly.',
    }
  }
  if (!params.to) {
    return {
      emailSent: false,
      emailNote: 'No recipient email supplied — share the copyable invite link directly.',
    }
  }

  try {
    await dispatchOverSmtp(cfg, {
      to: params.to,
      subject: `${params.inviterName} invited you to ${params.householdName} on Nomkin`,
      text: [
        `Hi!`,
        '',
        `${params.inviterName} invited you to join "${params.householdName}" on Nomkin.`,
        '',
        `Open your invite link to join:`,
        params.inviteUrl,
        '',
        `If your email was already added to the family profile, signing in or registering with ${params.to} will also join you automatically.`,
      ].join('\n'),
    })
    return { emailSent: true, emailNote: `Invite email dispatched to ${params.to}` }
  } catch (err) {
    return {
      emailSent: false,
      emailNote: `SMTP send failed (${err instanceof Error ? err.message : String(err)}) — invite link is still valid to copy.`,
    }
  }
}
