import { isRecord, readDeep } from './portal-records.ts'
import type { PortalFinalizeUploadInput, PortalUploadTarget, PortalUploadTargetInput } from './publish-types.ts'

export interface PortalHttpConfig {
  apiBaseUrl: string
  apiKey: string
  fetch?: typeof fetch
}

type PortalProcedureResult<T> = { _tag: 'Left'; left: { message: string; name?: string } } | { _tag: 'Right'; right: T }

/** Calls one tRPC procedure of the portal API and unwraps its result envelope. */
export async function callPortalProcedure<T>(
  config: PortalHttpConfig,
  procedure: string,
  input: unknown,
  method: 'mutation' | 'query' = 'mutation',
): Promise<T> {
  const url = new URL(`${config.apiBaseUrl.replace(/\/$/, '')}/trpc/${procedure}`)
  const headers: Record<string, string> = { accept: 'application/json', 'x-api-key': config.apiKey }
  const fetchImpl = config.fetch ?? fetch
  let response: Response

  if (method === 'query') {
    if (input !== undefined) {
      url.searchParams.set('input', JSON.stringify(input))
    }

    response = await fetchImpl(url, { headers, method: 'GET' })
  } else {
    headers['content-type'] = 'application/json'
    response = await fetchImpl(url, {
      body: input === undefined ? undefined : JSON.stringify(input),
      headers,
      method: 'POST',
    })
  }

  const text = await response.text()
  let payload: unknown

  try {
    payload = text.length > 0 ? JSON.parse(text) : null
  } catch {
    const preview = text.replace(/\s+/g, ' ').trim().slice(0, 180) || '[empty]'
    throw new Error(`Failed to parse portal response from ${procedure}: ${preview}`)
  }

  // Batched responses wrap the single result in an array-like object.
  const normalized = isRecord(payload) && '0' in payload ? payload['0'] : payload

  if (!response.ok) {
    const message = readDeep(normalized, 'error.message')
    if (typeof message === 'string' && message.length > 0) {
      throw new Error(`${procedure}: ${message}`)
    }

    const nested = readDeep(normalized, 'result.data')
    if (isRecord(nested) && nested._tag === 'Left') {
      const left = readDeep(nested, 'left.message')
      if (typeof left === 'string' && left.length > 0) {
        throw new Error(`${procedure}: ${left}`)
      }
    }

    throw new Error(`${procedure}: Portal request failed with status ${response.status}`)
  }

  const result = readDeep(normalized, 'result.data') ?? readDeep(normalized, 'result')
  return unwrapPortalResult<T>(result, `Portal request failed for ${procedure}`)
}

function unwrapPortalResult<T>(result: unknown, fallbackMessage: string): T {
  if (isRecord(result) && '_tag' in result) {
    const tagged = result as unknown as PortalProcedureResult<T>

    if (tagged._tag === 'Left') {
      throw new Error(tagged.left.message || fallbackMessage)
    }

    return tagged.right
  }

  return result as T
}

const CREATE_INGESTION_SESSION_RETRY_DELAYS_MS = [1500, 3000]

/**
 * `createIngestionSession` sits behind a gateway that occasionally answers with an HTML error page
 * while the portal is busy; those answers are retried a couple of times before giving up.
 */
export async function callCreateIngestionSessionWithRetry(
  config: PortalHttpConfig,
  input: Record<string, unknown>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<Record<string, unknown>> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await callPortalProcedure<Record<string, unknown>>(config, 'publication.createIngestionSession', input)
    } catch (error) {
      const delayMs = CREATE_INGESTION_SESSION_RETRY_DELAYS_MS[attempt]

      if (delayMs === undefined || !isRetryableCreateIngestionSessionError(error)) {
        throw error
      }

      await sleep(delayMs)
    }
  }
}

function isRetryableCreateIngestionSessionError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase()

  return (
    message.includes('failed to parse portal response from publication.createingestionsession') ||
    message.includes('gateway timeout') ||
    message.includes('bad gateway') ||
    message.includes('service unavailable') ||
    message.includes('unexpected token <')
  )
}

/** PUTs bytes to a presigned upload URL. */
export async function uploadBytes(
  uploadUrl: string,
  body: Uint8Array<ArrayBuffer>,
  contentType: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchImpl(uploadUrl, { body, headers: { 'content-type': contentType }, method: 'PUT' })

  if (!response.ok) {
    const preview = (await response.text()).replace(/\s+/g, ' ').trim()
    throw new Error(`Failed to upload file to the portal: ${preview || response.statusText}`)
  }
}

/**
 * Promotes a staged upload to its public key and returns the URL to reference. `createUploadTarget`
 * hands back a presigned URL that writes to `stagingKey`, not to the public key the same call reports as
 * `publicUrl`; until the upload is finalized, `publicUrl` is a 404. A portal that presigns the public key
 * directly returns no `stagingKey`, and that upload is already final.
 */
export async function finalizeUploadedFile(
  finalizeUpload: (input: PortalFinalizeUploadInput) => Promise<{ publicUrl: string }>,
  uploadTarget: PortalUploadTarget,
  input: PortalUploadTargetInput,
): Promise<string> {
  if (!uploadTarget.stagingKey) {
    return uploadTarget.publicUrl
  }

  const result = await finalizeUpload({ ...input, stagingKey: uploadTarget.stagingKey })
  return result.publicUrl || uploadTarget.publicUrl
}
