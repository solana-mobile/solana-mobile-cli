import { createSignableMessage, type MessagePartialSigner } from '@solana/kit'
import type { PublicationAttestationBlockData } from './publish-types.ts'

export interface PublicationAttestationResult {
  payload: string
  requestUniqueId: string
}

const REQUEST_UNIQUE_ID_LENGTH = 32

export function createRequestUniqueId(random: () => number = Math.random): string {
  return Array.from({ length: REQUEST_UNIQUE_ID_LENGTH }, () => String(Math.floor(random() * 10))).join('')
}

/**
 * Signs a JSON attestation of recent block data with the publisher key. The payload the portal verifies
 * is the 64-byte signature followed by the message bytes, base64-encoded.
 */
export async function createAttestationPayload(
  blockData: PublicationAttestationBlockData,
  signer: MessagePartialSigner,
  random?: () => number,
): Promise<PublicationAttestationResult> {
  const requestUniqueId = createRequestUniqueId(random)
  // The field order is part of the signed bytes, so it stays the one the portal has always received.
  // oxlint-disable-next-line sort-keys
  const attestation = {
    slot_number: blockData.slot,
    blockhash: blockData.blockhash,
    request_unique_id: requestUniqueId,
  }
  const message = new TextEncoder().encode(JSON.stringify(attestation))
  const [signatures] = await signer.signMessages([createSignableMessage(message)])
  const signature = signatures?.[signer.address]

  if (signature?.length !== 64) {
    throw new Error(`Invalid signature length: expected 64, got ${signature?.length ?? 0}`)
  }

  const signed = new Uint8Array(64 + message.length)
  signed.set(signature, 0)
  signed.set(message, 64)

  return { payload: Buffer.from(signed).toString('base64'), requestUniqueId }
}
