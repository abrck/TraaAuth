import { getHost } from '@/host'
import {
  authLogin,
  authSetup,
  fetchLoginDescriptor,
  listSoftware,
  normalizeServerUrl,
  serverAccountKey
} from './api'
import type {
  AuthSessionResult,
  LoginDescriptor,
  SavedCredentials,
  SavedServer,
  SoftwareSummary
} from '@shared/types'

interface AuthenticatedAccount {
  desc: LoginDescriptor
  session: AuthSessionResult
}

interface AuthenticatedAccountWithApps extends AuthenticatedAccount {
  apps: SoftwareSummary[]
}

export async function authenticateAccount(
  serverUrl: string,
  username: string,
  password: string,
  setupToken?: string
): Promise<AuthenticatedAccount> {
  const desc = await fetchLoginDescriptor(serverUrl)
  const session = desc.needs_setup
    ? await authSetup(serverUrl, username, password, setupToken)
    : await authLogin(serverUrl, username, password)
  return { desc, session }
}

export async function authenticateAndListSoftware(
  serverUrl: string,
  username: string,
  password: string,
  setupToken?: string
): Promise<AuthenticatedAccountWithApps> {
  const { desc, session } = await authenticateAccount(serverUrl, username, password, setupToken)
  const apps = await listSoftware({ serverUrl, token: session.token })
  return { desc, session, apps }
}

export async function loadAccountCredentials(
  url: string,
  username?: string
): Promise<SavedCredentials | null> {
  const key = serverAccountKey(url, username)
  if (!key) return null
  return getHost().credentials.get(key)
}

export async function saveAccountCredentials(
  url: string,
  cred: SavedCredentials
): Promise<boolean> {
  const key = serverAccountKey(url, cred.username)
  if (!key || !cred.username || !cred.password) return false
  return getHost().credentials.save(key, cred)
}

export async function removeAccountCredentials(url: string, username?: string): Promise<void> {
  const key = serverAccountKey(url, username)
  if (!key) return
  await getHost().credentials.remove(key)
}

export async function loginWithSavedAccount(srv: SavedServer): Promise<
  | { missing: true; normalized: string }
  | {
      missing: false
      normalized: string
      cred: SavedCredentials
      desc: LoginDescriptor
      session: AuthSessionResult
      apps: SoftwareSummary[]
    }
> {
  const normalized = normalizeServerUrl(srv.url)
  const cred = await loadAccountCredentials(normalized, srv.username)
  if (!cred) {
    return { missing: true, normalized }
  }
  const { desc, session, apps } = await authenticateAndListSoftware(
    normalized,
    cred.username,
    cred.password
  )
  return { missing: false, normalized, cred, desc, session, apps }
}
