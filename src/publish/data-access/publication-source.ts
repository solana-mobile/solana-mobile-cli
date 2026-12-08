import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { Readable } from 'node:stream'
import { APK_CONTENT_TYPE, describeLocalFileError, ensureApkFileName, inferFileNameFromUrl } from './portal-files.ts'
import { finalizeUploadedFile } from './portal-http.ts'
import type { PortalClient, PortalIngestionSource, PublicationLogger, PublicationSource } from './publish-types.ts'

export async function hashFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256')

  try {
    for await (const chunk of createReadStream(filePath)) {
      hash.update(chunk as Uint8Array)
    }
  } catch (error) {
    throw describeLocalFileError(filePath, error)
  }

  return hash.digest('hex')
}

/** Streams a local APK to the portal's upload target and returns the portal-hosted source for it. */
async function uploadLocalApk(
  client: PortalClient,
  source: Extract<PublicationSource, { kind: 'apk-file' }>,
  logger?: PublicationLogger,
): Promise<PortalIngestionSource> {
  const fileStat = await stat(source.filePath).catch((error: unknown) => {
    throw describeLocalFileError(source.filePath, error)
  })
  const fileHash = await hashFileSha256(source.filePath)
  const fileName = ensureApkFileName(source.fileName || basename(source.filePath))
  const bytesTotal = fileStat.size

  logger?.info?.('Uploading APK to the portal', {
    bytesTotal,
    bytesUploaded: 0,
    fileName,
    status: 'running',
    step: 'source.upload',
  })

  const uploadInput = { contentType: APK_CONTENT_TYPE, fileExtension: 'apk', fileHash }
  const uploadTarget = await client.createUploadTarget(uploadInput)

  let bytesUploaded = 0
  let lastLoggedBytes = 0
  let lastLoggedAt = 0
  const minByteDelta = Math.max(256 * 1024, Math.floor(bytesTotal * 0.01))
  const reportProgress = (force = false) => {
    const now = Date.now()

    if (
      !force &&
      bytesUploaded < bytesTotal &&
      now - lastLoggedAt < 250 &&
      bytesUploaded - lastLoggedBytes < minByteDelta
    ) {
      return
    }

    lastLoggedAt = now
    lastLoggedBytes = bytesUploaded
    logger?.debug?.('Uploading APK to the portal', {
      bytesTotal,
      bytesUploaded,
      fileName,
      status: 'running',
      step: 'source.upload',
    })
  }

  // Node's web-stream types and the DOM lib disagree on the generic, hence the cast.
  const body = (Readable.toWeb(createReadStream(source.filePath)) as unknown as ReadableStream<Uint8Array>).pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytesUploaded += chunk.byteLength
        reportProgress()
        controller.enqueue(chunk)
      },
    }),
  )

  // A fixed content-length keeps presigned object-storage URLs happy, which refuse chunked uploads.
  const response = await (client.fetch ?? fetch)(uploadTarget.uploadUrl, {
    body,
    duplex: 'half',
    headers: { 'content-length': String(bytesTotal), 'content-type': APK_CONTENT_TYPE },
    method: 'PUT',
  } as unknown as RequestInit)

  if (!response.ok) {
    throw new Error(`Failed to upload the APK to the portal: ${response.status} ${response.statusText}`)
  }

  bytesUploaded = bytesTotal
  reportProgress(true)

  const releaseFileUrl = await finalizeUploadedFile((input) => client.finalizeUpload(input), uploadTarget, uploadInput)

  logger?.info?.('APK uploaded to the portal', {
    bytesTotal,
    bytesUploaded: bytesTotal,
    fileName,
    status: 'complete',
    step: 'source.upload',
  })

  return {
    contentType: APK_CONTENT_TYPE,
    kind: 'portalUpload',
    releaseFileHash: fileHash,
    releaseFileName: fileName,
    releaseFileSize: bytesTotal,
    releaseFileUrl,
  }
}

/** Turns the CLI's source into one the portal ingests: a local file is uploaded first, a URL is passed on. */
export async function preparePublicationSource(
  client: PortalClient,
  source: PublicationSource,
  logger?: PublicationLogger,
): Promise<PortalIngestionSource> {
  if (source.kind === 'apk-file') {
    return uploadLocalApk(client, source, logger)
  }

  const fileName = source.fileName ?? inferFileNameFromUrl(source.url)
  logger?.info?.('Using the APK URL as the release source', { fileName, status: 'complete', step: 'source.ready' })

  return { apkUrl: source.url, kind: 'externalUrl', releaseFileName: fileName }
}
