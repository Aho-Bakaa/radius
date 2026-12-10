import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const MAX_ACCOUNTS = 12
const REFRESH_INTERVAL_MS = 5 * 60 * 1000
const EMAIL_LABEL = /^[a-z0-9._+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i

type RememberedEmailAccount = {
  service: 'Gmail'
  accountLabel: string
  reopenUrl: string
  lastVerifiedAt: number
}

export function gmailReopenUrl(rawUrl: string): string | null {
  const url = URL.parse(rawUrl)
  if (url?.origin !== 'https://mail.google.com' || url.username || url.password) return null
  const mailbox = /^\/mail\/u\/(\d{1,4})\/?$/.exec(url.pathname)
  return mailbox ? `https://mail.google.com/mail/u/${mailbox[1]}/#inbox` : null
}

/** Serialized into the browser's isolated world. Return only the active
 * mailbox's account address from the visible Google account control. */
export function readGmailAccountLabel(): string | null {
  const search = [...document.querySelectorAll('input[name="q"]')].find(
    element => element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible',
  )
  if (!search) return null

  for (const link of document.querySelectorAll('a[aria-label][href^="https://accounts.google.com/SignOutOptions?"]')) {
    if (link.getClientRects().length === 0 || getComputedStyle(link).visibility !== 'visible') continue
    const label = link.getAttribute('aria-label') ?? ''
    const account = /\(([a-z0-9._+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)\)\s*$/i.exec(label)?.[1]
    if (account && account.length <= 254) return account
  }
  return null
}

function isEmailLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && EMAIL_LABEL.test(value)
}

function isRememberedAccount(value: unknown): value is RememberedEmailAccount {
  if (!value || typeof value !== 'object') return false
  const account = value as Partial<RememberedEmailAccount>
  return account.service === 'Gmail'
    && isEmailLabel(account.accountLabel)
    && typeof account.reopenUrl === 'string'
    && gmailReopenUrl(account.reopenUrl) === account.reopenUrl
    && typeof account.lastVerifiedAt === 'number'
    && Number.isFinite(account.lastVerifiedAt)
    && account.lastVerifiedAt > 0
}

function accountFile(storagePath: string): string {
  return path.join(storagePath, 'radius-remembered-email.json')
}

export function listRememberedEmailAccounts(storagePath: string): RememberedEmailAccount[] {
  try {
    const records: unknown = JSON.parse(readFileSync(accountFile(storagePath), 'utf8'))
    if (!Array.isArray(records)) return []
    return records.filter(isRememberedAccount)
      .sort((left, right) => right.lastVerifiedAt - left.lastVerifiedAt)
      .slice(0, MAX_ACCOUNTS)
      .map(({ service, accountLabel, reopenUrl, lastVerifiedAt }) => ({ service, accountLabel, reopenUrl, lastVerifiedAt }))
  } catch {
    return []
  }
}

export function rememberGmailAccount(storagePath: string, url: string, label: unknown, now = Date.now()): void {
  const reopenUrl = gmailReopenUrl(url)
  if (!reopenUrl || !isEmailLabel(label)) return
  const accountLabel = label.toLowerCase()
  const accounts = listRememberedEmailAccounts(storagePath)
  const previous = accounts.find(account => account.accountLabel === accountLabel)
  if (previous?.reopenUrl === reopenUrl && now - previous.lastVerifiedAt < REFRESH_INTERVAL_MS) return

  const records: RememberedEmailAccount[] = [
    { service: 'Gmail', accountLabel, reopenUrl, lastVerifiedAt: now },
    ...accounts.filter(account => account.accountLabel !== accountLabel),
  ]
  const file = accountFile(storagePath)
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(records.slice(0, MAX_ACCOUNTS)), { mode: 0o600, flag: 'wx' })
    renameSync(temporary, file)
  } catch {
    // Remembering accounts is best-effort and must never break browser tools.
    try { rmSync(temporary, { force: true }) } catch { /* Best-effort cleanup. */ }
  }
}
