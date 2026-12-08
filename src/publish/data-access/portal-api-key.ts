import { password } from '@clack/prompts'

export const PORTAL_API_KEY_ENV = 'DAPP_STORE_API_KEY'
export const PORTAL_API_KEYS_URL = 'https://publish.solanamobile.com/dashboard/settings/api-keys'

export type SecretPrompt = (options: { message: string }) => Promise<string | symbol>

export interface ResolvePortalApiKeyDependencies {
  env?: Partial<Record<string, string>>
  promptSecret?: SecretPrompt
  readStdin?: () => Promise<string>
  stdinIsTty?: boolean
}

const defaultSecretPrompt: SecretPrompt = ({ message }) =>
  password({ message, validate: (value) => (value?.trim() ? undefined : 'An API key is required.') })

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = []

  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk as Uint8Array))
  }

  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Resolves the portal API key: `DAPP_STORE_API_KEY`, or stdin with `--api-key-stdin`, or a hidden
 * prompt. A cancelled prompt returns the clack cancel symbol for the caller to handle.
 */
export async function resolvePortalApiKey(
  options: { apiKeyStdin?: boolean },
  {
    env = process.env,
    promptSecret = defaultSecretPrompt,
    readStdin = readAllStdin,
    stdinIsTty = process.stdin.isTTY === true,
  }: ResolvePortalApiKeyDependencies = {},
): Promise<string | symbol> {
  if (options.apiKeyStdin) {
    if (stdinIsTty) {
      throw new Error(
        `--api-key-stdin expects the API key on stdin, for example: printf '%s' "$${PORTAL_API_KEY_ENV}" | ...`,
      )
    }

    const value = (await readStdin()).trim()
    if (!value) {
      throw new Error('No API key was provided on stdin.')
    }

    return value
  }

  const fromEnv = env[PORTAL_API_KEY_ENV]?.trim()
  if (fromEnv) {
    return fromEnv
  }

  return promptSecret({
    message: `Portal API key (${PORTAL_API_KEY_ENV} is not set; create one at ${PORTAL_API_KEYS_URL})`,
  })
}
