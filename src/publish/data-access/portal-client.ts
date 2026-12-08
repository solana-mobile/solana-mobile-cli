import { createHash } from 'node:crypto'
import { inferFileNameFromUrl } from './portal-files.ts'
import {
  callCreateIngestionSessionWithRetry,
  callPortalProcedure,
  finalizeUploadedFile,
  type PortalHttpConfig,
  uploadBytes,
} from './portal-http.ts'
import { asRecord, isRecord } from './portal-records.ts'
import { buildReleaseMetadataDocument, type RemoteFilePayload } from './portal-release-metadata.ts'
import {
  inferPublicationSourceKind,
  mapBackendBundleToPublicationBundle,
  translateBackendIngestionSession,
  translateBackendPublicationSession,
} from './portal-translators.ts'
import type {
  PortalClient,
  PortalFinalizeUploadInput,
  PortalFinalizeUploadResult,
  PortalIngestionSource,
  PortalUploadTarget,
  PortalUploadTargetInput,
  PublicationBundle,
  PublicationIngestionSession,
} from './publish-types.ts'

type BackendRecord = Record<string, unknown>

/**
 * Creates the client for one publication run. Besides calling the portal's tRPC procedures, it keeps
 * the identifiers the portal hands out along the way, so that later calls which need the publication
 * session or release metadata URI can be made with only a release id, and it builds and uploads the
 * release NFT metadata when the portal has not done so for a release yet.
 */
export function createPortalClient(config: PortalHttpConfig): PortalClient {
  const metadataUriByReleaseId = new Map<string, string>()
  const publicationSessionIdByReleaseId = new Map<string, string>()
  let currentPublicationSessionId: string | undefined
  let currentReleaseId: string | undefined

  const remember = (releaseId?: string | null, publicationSessionId?: string | null) => {
    if (releaseId) {
      currentReleaseId = releaseId
    }

    if (publicationSessionId) {
      currentPublicationSessionId = publicationSessionId
    }

    if (releaseId && publicationSessionId) {
      publicationSessionIdByReleaseId.set(releaseId, publicationSessionId)
    }
  }

  const createUploadTarget = (input: PortalUploadTargetInput) =>
    callPortalProcedure<PortalUploadTarget>(config, 'publication.createUploadTarget', input)
  const finalizeUpload = (input: PortalFinalizeUploadInput) =>
    callPortalProcedure<PortalFinalizeUploadResult>(config, 'publication.finalizeUpload', input)

  const translateIngestion = (backendResult: BackendRecord): PublicationIngestionSession => {
    const session = translateBackendIngestionSession(
      backendResult,
      asRecord(backendResult.bundle),
      asRecord(backendResult.publicationSession),
    )
    remember(session.releaseId, session.publicationSessionId ?? session.publicationSession?.id)
    return session
  }

  const uploadReleaseMetadata = async (bundle: PublicationBundle): Promise<string> => {
    const cached = metadataUriByReleaseId.get(bundle.releaseId)
    if (cached) {
      return cached
    }

    if (bundle.release.releaseMetadataUri) {
      metadataUriByReleaseId.set(bundle.releaseId, bundle.release.releaseMetadataUri)
      return bundle.release.releaseMetadataUri
    }

    const document = await buildReleaseMetadataDocument(
      {
        createUploadTarget,
        fetch: config.fetch,
        fetchRemoteFile: (input) => callPortalProcedure<RemoteFilePayload>(config, 'fetchRemoteFile', input, 'query'),
        finalizeUpload,
      },
      bundle,
      inferPublicationSourceKind(bundle.metadata?.installFile.origin === 'external' ? 'externalUrl' : 'portalUpload'),
    )
    delete document.__origin

    const bytes = new Uint8Array(Buffer.from(JSON.stringify(document), 'utf8'))
    const uploadInput = {
      contentType: 'application/json',
      fileExtension: 'json',
      fileHash: createHash('sha256').update(bytes).digest('hex'),
    }
    const uploadTarget = await createUploadTarget(uploadInput)
    await uploadBytes(uploadTarget.uploadUrl, bytes, 'application/json', config.fetch)
    const metadataUri = await finalizeUploadedFile(finalizeUpload, uploadTarget, uploadInput)

    metadataUriByReleaseId.set(bundle.releaseId, metadataUri)
    return metadataUri
  }

  return {
    cleanupRelease: (input) => callPortalProcedure(config, 'publication.cleanupRelease', input),

    async createIngestionSession(input) {
      const backendResult = await callCreateIngestionSessionWithRetry(config, {
        idempotencyKey: input.idempotencyKey,
        source: toBackendSource(input.source),
        whatsNew: input.whatsNew,
      })

      return translateIngestion(backendResult)
    },

    createUploadTarget,
    fetch: config.fetch,
    finalizeUpload,

    getAttestationBlockData: () => callPortalProcedure(config, 'attestation.getBlockData', {}, 'query'),

    async getIngestionSession(input) {
      const backendResult = await callPortalProcedure<BackendRecord>(
        config,
        'publication.getIngestionSession',
        { sessionId: input.sessionId },
        'query',
      )

      return translateIngestion(backendResult)
    },

    async getPublicationBundle({ releaseId }) {
      const backendBundle = await callPortalProcedure<BackendRecord>(
        config,
        'publication.getPublicationBundle',
        { releaseId },
        'query',
      )

      const linkedSessionId = publicationSessionIdByReleaseId.get(releaseId) || currentPublicationSessionId
      const linkedSession = linkedSessionId
        ? translateBackendPublicationSession(
            await callPortalProcedure<BackendRecord>(
              config,
              'publication.getPublicationSession',
              { publicationSessionId: linkedSessionId, releaseId },
              'query',
            ),
          )
        : undefined

      const backendRelease = asRecord(backendBundle.release)
      const releaseMetadataUri =
        metadataUriByReleaseId.get(releaseId) ||
        (isRecord(backendRelease) && typeof backendRelease.nftMetadataUri === 'string' && backendRelease.nftMetadataUri
          ? backendRelease.nftMetadataUri
          : await uploadReleaseMetadata(mapBackendBundleToPublicationBundle(backendBundle, '', 'portal')))
      metadataUriByReleaseId.set(releaseId, releaseMetadataUri)

      const bundle = mapBackendBundleToPublicationBundle(
        backendBundle,
        releaseMetadataUri,
        inferPublicationSourceKind(
          currentReleaseId && publicationSessionIdByReleaseId.has(currentReleaseId) ? 'portalUpload' : 'externalUrl',
        ),
      )
      bundle.releaseId = bundle.releaseId || releaseId
      bundle.publicationSessionId =
        bundle.publicationSessionId ||
        linkedSession?.id ||
        publicationSessionIdByReleaseId.get(releaseId) ||
        currentPublicationSessionId ||
        ''
      bundle.ingestionSessionId = bundle.ingestionSessionId || linkedSession?.ingestionSessionId || ''

      remember(bundle.releaseId, bundle.publicationSessionId)
      return bundle
    },

    async getPublicationSession(input) {
      const backendResult = await callPortalProcedure<BackendRecord>(
        config,
        'publication.getPublicationSession',
        {
          publicationSessionId:
            input.publicationSessionId ||
            (input.releaseId ? publicationSessionIdByReleaseId.get(input.releaseId) : undefined),
          releaseId: input.releaseId,
        },
        'query',
      )

      const session = translateBackendPublicationSession(backendResult)
      remember(session.releaseId, session.id)
      return session
    },

    markReleaseCollectionAsVerified: (input) =>
      callPortalProcedure(config, 'publication.markReleaseCollectionAsVerified', input),

    prepareReleaseNftTransaction: (input) =>
      callPortalProcedure(config, 'publication.prepareReleaseNftTransaction', input),

    prepareVerifyCollectionTransaction: (input) =>
      callPortalProcedure(config, 'publication.prepareVerifyCollectionTransaction', input),

    saveReleaseNftData: (input) => callPortalProcedure(config, 'publication.saveReleaseNftData', input),

    submitSignedTransaction: (input) =>
      callPortalProcedure(config, 'publication.submitSignedTransaction', {
        publicationSessionId: input.publicationSessionId || currentPublicationSessionId,
        signedTransaction: input.signedTransaction,
      }),

    submitToStore: (input) =>
      callPortalProcedure(config, 'publication.submitToStore', {
        attestation: { payload: input.attestation.payload, requestUniqueId: input.attestation.requestUniqueId },
        releaseId: input.releaseId,
        whatsNew: input.whatsNew,
      }),
  }
}

function toBackendSource(source: PortalIngestionSource): Record<string, unknown> {
  switch (source.kind) {
    case 'portalUpload':
      return {
        kind: 'portalUpload',
        releaseFileName: source.releaseFileName,
        releaseFileSize: source.releaseFileSize,
        releaseFileUrl: source.releaseFileUrl,
      }
    case 'existingRelease':
      return { kind: 'existingRelease', sourceReleaseId: source.sourceReleaseId }
    default:
      return {
        apkUrl: source.apkUrl,
        kind: 'externalUrl',
        releaseFileName: source.releaseFileName || inferFileNameFromUrl(source.apkUrl),
      }
  }
}
