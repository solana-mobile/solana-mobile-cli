import {
  type Address,
  address,
  createSolanaRpc,
  isSolanaError,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
} from '@solana/kit'

const LAMPORTS_PER_SOL = 1_000_000_000
export const DEFAULT_MAINNET_RPC_URL = 'https://api.mainnet-beta.solana.com'
// The public mainnet RPC rate-limits often, and kit does not retry HTTP 429 on its own.
const RATE_LIMIT_RETRY_DELAYS_MS = [500, 1000, 2000]

// Minting the release NFT currently needs roughly 0.015 SOL in rent plus fees. The buffer makes
// publishing fail before the APK is uploaded rather than at the mint.
export const MIN_PUBLICATION_SIGNER_BALANCE_LAMPORTS = 16_000_000

export interface BalanceClient {
  getBalance(signerAddress: Address): Promise<bigint>
}

export type BalanceClientFactory = (rpcUrl: string) => BalanceClient

export interface SignerBalanceCheckInput {
  localDev?: boolean
  rpcUrl?: string
  signerAddress: string
}

export interface SignerBalanceCheckResult {
  /** The signer balance, unless the check was skipped or the RPC failed. */
  balanceLamports?: bigint
  /** Set when the RPC failed and publishing continues without the check. */
  warning?: string
}

export function createBalanceClient(
  rpcUrl: string,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): BalanceClient {
  const rpc = createSolanaRpc(rpcUrl)

  return {
    async getBalance(signerAddress) {
      for (let attempt = 0; ; attempt += 1) {
        try {
          const { value } = await rpc.getBalance(signerAddress, { commitment: 'confirmed' }).send()
          return value
        } catch (error) {
          const delayMs = RATE_LIMIT_RETRY_DELAYS_MS[attempt]

          if (
            delayMs === undefined ||
            !isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) ||
            error.context.statusCode !== 429
          ) {
            throw error
          }

          await sleep(delayMs)
        }
      }
    },
  }
}

/** The RPC to check the balance against: the flag, else mainnet, else nothing against a local portal. */
export function resolveBalanceCheckRpcUrl(input: { localDev?: boolean; rpcUrl?: string }): string | undefined {
  const explicit = input.rpcUrl?.trim()

  if (explicit) {
    return explicit
  }

  return input.localDev ? undefined : DEFAULT_MAINNET_RPC_URL
}

function formatSol(lamports: bigint | number): string {
  return (Number(lamports) / LAMPORTS_PER_SOL).toFixed(6)
}

/**
 * Checks that the publisher key holds enough SOL to mint the release NFT. Too low a balance fails;
 * an RPC that cannot be reached only warns, since the mint itself reports a real shortfall.
 */
export async function checkSignerBalance(
  input: SignerBalanceCheckInput,
  clientFactory: BalanceClientFactory = createBalanceClient,
): Promise<SignerBalanceCheckResult> {
  const rpcUrl = resolveBalanceCheckRpcUrl(input)

  if (!rpcUrl) {
    return {}
  }

  let signerAddress: Address
  try {
    signerAddress = address(input.signerAddress)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Invalid signer public key for the balance check: ${input.signerAddress}. ${detail}`)
  }

  let balanceLamports: bigint
  try {
    balanceLamports = await clientFactory(rpcUrl).getBalance(signerAddress)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      warning: `Unable to confirm the signer balance via ${rpcUrl}. Continuing without a SOL preflight check: ${detail}`,
    }
  }

  if (balanceLamports < BigInt(MIN_PUBLICATION_SIGNER_BALANCE_LAMPORTS)) {
    throw new Error(
      `Signer ${input.signerAddress} has ${formatSol(balanceLamports)} SOL, but publishing needs at least ${formatSol(MIN_PUBLICATION_SIGNER_BALANCE_LAMPORTS)} SOL available before it starts.`,
    )
  }

  return { balanceLamports }
}
