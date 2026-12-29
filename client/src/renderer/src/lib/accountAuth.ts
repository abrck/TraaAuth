import { authLogin, authSetup, fetchLoginDescriptor, listSoftware } from './api'
import type { AuthSessionResult, LoginDescriptor, SoftwareSummary } from '@shared/types'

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
  password: string
): Promise<AuthenticatedAccount> {
  const desc = await fetchLoginDescriptor(serverUrl)
  const session = desc.needs_setup
    ? await authSetup(serverUrl, username, password)
    : await authLogin(serverUrl, username, password)
  return { desc, session }
}

export async function authenticateAndListSoftware(
  serverUrl: string,
  username: string,
  password: string
): Promise<AuthenticatedAccountWithApps> {
  const { desc, session } = await authenticateAccount(serverUrl, username, password)
  const apps = await listSoftware({ serverUrl, token: session.token })
  return { desc, session, apps }
}
