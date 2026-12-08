export const DEFAULT_LOCAL_PORTAL_URL = 'http://localhost:3333'
export const DEFAULT_PRODUCTION_PORTAL_URL = 'https://publish.solanamobile.com'
export const PORTAL_URL_ENV = 'DAPP_STORE_PORTAL_URL'

export interface ResolvePortalTargetsInput {
  env?: Partial<Record<string, string>>
  localDev?: boolean
  portalUrl?: string
}

/**
 * Resolves the portal API base URL from the `--portal-url` flag, the `DAPP_STORE_PORTAL_URL` variable,
 * or the production portal. Only `--local-dev` allows plain HTTP, and then only to localhost.
 */
export function resolvePortalApiBaseUrl({ env = process.env, localDev, portalUrl }: ResolvePortalTargetsInput): string {
  const configured =
    portalUrl?.trim() || env.DAPP_STORE_PORTAL_URL?.trim() || (localDev ? DEFAULT_LOCAL_PORTAL_URL : undefined)
  const normalizedPortalUrl = normalizeUrl(configured || DEFAULT_PRODUCTION_PORTAL_URL)
  const apiBaseUrl = deriveApiBaseUrl(normalizedPortalUrl)

  if (localDev) {
    if (!isLocalhostUrl(apiBaseUrl)) {
      throw new Error(`--local-dev only allows localhost portal endpoints. Received portal URL: ${normalizedPortalUrl}`)
    }
  } else if (new URL(apiBaseUrl).protocol !== 'https:') {
    throw new Error(
      `Portal endpoints must use HTTPS unless --local-dev is set. Received portal URL: ${normalizedPortalUrl}`,
    )
  }

  return apiBaseUrl
}

function normalizeUrl(value: string): string {
  try {
    return new URL(value).toString().replace(/\/$/, '')
  } catch {
    throw new Error(`Invalid portal URL: ${value}`)
  }
}

function deriveApiBaseUrl(portalUrl: string): string {
  const url = new URL(portalUrl)
  const basePath = url.pathname.replace(/\/$/, '')
  url.pathname = basePath.length === 0 ? '/api' : `${basePath}/api`
  return url.toString().replace(/\/$/, '')
}

function isLocalhostUrl(url: string): boolean {
  const { hostname } = new URL(url)
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'
}
