import { readFile } from 'node:fs/promises'
import { createKeyPairSignerFromBytes, type KeyPairSigner } from '@solana/kit'

/** Loads a Solana CLI JSON keypair file (an array of 64 secret key bytes). */
export async function loadKeypairSignerFromFile(path: string): Promise<KeyPairSigner> {
  try {
    const bytes = JSON.parse(await readFile(path, 'utf8')) as unknown

    if (!Array.isArray(bytes)) {
      throw new Error('expected a JSON array of bytes')
    }

    return await createKeyPairSignerFromBytes(new Uint8Array(bytes))
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Unable to load a Solana keypair from ${path}: ${detail}`)
  }
}
