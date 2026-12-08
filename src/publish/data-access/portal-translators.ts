import { inferFileNameFromUrl, inferMimeType } from './portal-files.ts'
import { firstString, isRecord, numberOr, optionalString, stringArray, stringOr } from './portal-records.ts'
import type {
  PublicationBundle,
  PublicationCheckpoint,
  PublicationIngestionSession,
  PublicationSession,
  PublicationSessionStage,
} from './publish-types.ts'

export type PortalSourceKind = 'external' | 'portal'

export function inferPublicationSourceKind(sourceKind?: string): PortalSourceKind {
  return sourceKind === 'externalUrl' ? 'external' : 'portal'
}

function buildInstallFileDetails(release: Record<string, unknown>, installFile: Record<string, unknown>) {
  const url = stringOr(installFile.uri, stringOr(release.releaseFileUrl, ''))
  const fileName = stringOr(release.releaseFileName, inferFileNameFromUrl(url))

  return {
    canonicalUrl: stringOr(installFile.canonicalUrl, url),
    fileName,
    mimeType: stringOr(installFile.mimeType, inferMimeType(fileName)),
    sha256: optionalString(installFile.sha256),
    size: numberOr(installFile.size, 0),
    url,
  }
}

/** Maps a raw `publication.getPublicationBundle` record onto the bundle the workflow reads. */
export function mapBackendBundleToPublicationBundle(
  backendBundle: Record<string, unknown>,
  releaseMetadataUri: string,
  sourceKind: PortalSourceKind,
): PublicationBundle {
  const release = isRecord(backendBundle.release) ? backendBundle.release : {}
  const dapp = isRecord(backendBundle.dapp) ? backendBundle.dapp : {}
  const publisher = isRecord(backendBundle.publisher) ? backendBundle.publisher : {}
  const installFile = isRecord(backendBundle.installFile) ? backendBundle.installFile : {}
  const signerAuthority = isRecord(backendBundle.signerAuthority) ? backendBundle.signerAuthority : {}
  const installFileDetails = buildInstallFileDetails(release, installFile)

  const releaseName = stringOr(release.localizedName, stringOr(dapp.dappName, 'Release update'))
  const description = stringOr(dapp.description, '')
  const shortDescription = stringOr(release.shortDescription, stringOr(dapp.subtitle, description.slice(0, 50)))
  const localizedShortDescription = stringOr(release.shortDescription, description.slice(0, 50))
  const longDescription = stringOr(release.longDescription, description)
  const newInVersion = stringOr(release.newInVersion, '')
  const walletAddress = stringOr(dapp.walletAddress, '')
  const signerFallback = stringOr(
    signerAuthority.dappWalletAddress,
    stringOr(signerAuthority.collectionAuthority, walletAddress),
  )
  const resolvedMetadataUri = releaseMetadataUri || optionalString(release.nftMetadataUri)
  const installFileBundle = {
    canonicalUrl: installFileDetails.canonicalUrl,
    fileName: installFileDetails.fileName,
    mimeType: installFileDetails.mimeType,
    origin: sourceKind,
    sha256: installFileDetails.sha256,
    size: installFileDetails.size,
    uri: installFileDetails.url,
    url: installFileDetails.url,
  }

  return {
    dapp: {
      androidPackage: stringOr(dapp.androidPackage, stringOr(release.androidPackage, '')),
      appWebsite: optionalString(dapp.appWebsite),
      bannerUrl: optionalString(dapp.bannerUrl),
      contactEmail: optionalString(dapp.contactEmail),
      copyrightUrl: optionalString(dapp.copyrightUrl),
      dappIconUrl: optionalString(dapp.dappIconUrl),
      dappName: stringOr(dapp.dappName, releaseName),
      dappPreviewUrls: stringArray(dapp.dappPreviewUrls),
      description,
      editorsChoiceGraphicUrl: optionalString(dapp.editorsChoiceGraphicUrl),
      featureGraphicUrl: optionalString(dapp.featureGraphicUrl),
      id: stringOr(dapp.id, ''),
      languages: stringArray(dapp.languages),
      licenseUrl: optionalString(dapp.licenseUrl),
      nftMintAddress: stringOr(dapp.nftMintAddress, ''),
      privacyPolicyUrl: optionalString(dapp.privacyPolicyUrl),
      subtitle: optionalString(dapp.subtitle),
      supportEmail: stringOr(dapp.supportEmail, stringOr(publisher.supportEmail, '')),
      walletAddress,
      website: optionalString(dapp.website ?? dapp.appWebsite),
    },
    ingestionSessionId: stringOr(backendBundle.ingestionSessionId, ''),
    installFile: installFileBundle,
    metadata: {
      installFile: installFileBundle,
      legal: {
        copyrightUrl: optionalString(dapp.copyrightUrl),
        licenseUrl: optionalString(dapp.licenseUrl),
        privacyPolicyUrl: optionalString(dapp.privacyPolicyUrl),
      },
      locales: stringArray(dapp.languages),
      localizedName: releaseName,
      localizedStrings: [
        {
          locale: 'en-US',
          longDescription,
          name: releaseName,
          newInVersion,
          shortDescription: localizedShortDescription,
        },
      ],
      longDescription,
      media: [],
      newInVersion,
      publisherWebsite: optionalString(publisher.website),
      releaseMetadataUri: resolvedMetadataUri,
      shortDescription,
      supportEmail: optionalString(publisher.supportEmail),
      website: optionalString(dapp.appWebsite),
    },
    publicationSessionId: stringOr(backendBundle.publicationSessionId, ''),
    publisher: {
      email: stringOr(publisher.email, ''),
      id: stringOr(publisher.id, ''),
      name: stringOr(publisher.name, ''),
      supportEmail: stringOr(publisher.supportEmail, stringOr(dapp.supportEmail, stringOr(publisher.email, ''))),
      type: publisher.type === 'individual' ? 'individual' : 'organization',
      website: stringOr(publisher.website, ''),
    },
    release: {
      androidPackage: stringOr(release.androidPackage, stringOr(dapp.androidPackage, '')),
      certificateFingerprint: optionalString(release.certificateFingerprint),
      id: stringOr(release.id, stringOr(backendBundle.releaseId, '')),
      locales: stringArray(release.locales),
      localizedName: stringOr(release.localizedName, releaseName),
      longDescription: optionalString(release.longDescription),
      minSdkVersion: typeof release.minSdkVersion === 'number' ? release.minSdkVersion : null,
      newInVersion,
      nftMetadataUri: optionalString(release.nftMetadataUri),
      nftMintAddress: optionalString(release.nftMintAddress),
      permissions: stringArray(release.permissions),
      releaseFileHash:
        typeof release.releaseFileHash === 'string' ? release.releaseFileHash : installFileDetails.sha256,
      releaseFileName: stringOr(release.releaseFileName, installFileDetails.fileName),
      releaseFileSize: numberOr(release.releaseFileSize, installFileDetails.size),
      releaseFileUrl: stringOr(release.releaseFileUrl, installFileDetails.url) || undefined,
      releaseMetadataUri: resolvedMetadataUri,
      releaseMintAddress: optionalString(release.nftMintAddress),
      releaseName,
      shortDescription: optionalString(release.shortDescription),
      targetSdkVersion: typeof release.targetSdkVersion === 'number' ? release.targetSdkVersion : null,
      versionCode: numberOr(release.versionCode, 1),
      versionName: stringOr(release.versionName, String(release.versionCode ?? '1')),
    },
    releaseId: stringOr(backendBundle.releaseId, stringOr(release.id, '')),
    signerAuthority: {
      acceptedSignerRoles: Array.isArray(signerAuthority.acceptedSignerRoles)
        ? (signerAuthority.acceptedSignerRoles as Array<'payer' | 'publisher'>)
        : ['publisher', 'payer'],
      appMintAddress: stringOr(signerAuthority.appMintAddress, stringOr(dapp.nftMintAddress, '')),
      collectionAuthority: stringOr(
        signerAuthority.collectionAuthority,
        stringOr(signerAuthority.dappWalletAddress, walletAddress),
      ),
      dappId: stringOr(dapp.id, ''),
      dappWalletAddress: stringOr(
        signerAuthority.dappWalletAddress,
        stringOr(signerAuthority.requiredSigner, walletAddress),
      ),
      feePayer: optionalString(signerAuthority.feePayer),
      mintSigner: stringOr(signerAuthority.mintSigner, signerFallback),
      requiredSigner: stringOr(signerAuthority.requiredSigner, signerFallback),
      sameSignerRequired:
        typeof signerAuthority.sameSignerRequired === 'boolean' ? signerAuthority.sameSignerRequired : true,
    },
  }
}

const STAGES: PublicationSessionStage[] = [
  'Attested',
  'Failed',
  'MintSaved',
  'MintSubmitted',
  'PreparedForMint',
  'Submitted',
  'VerificationSubmitted',
  'Verified',
]

function readStage(value: unknown): PublicationSessionStage {
  return STAGES.find((stage) => stage === value) ?? 'PreparedForMint'
}

/** Where a session got to: its stage when the portal reports one, else inferred from what it recorded. */
function resolveCheckpoint(session: Record<string, unknown>, stage: PublicationSessionStage): PublicationCheckpoint {
  switch (stage) {
    case 'Submitted':
      return 'submitted'
    case 'Attested':
    case 'Verified':
    case 'VerificationSubmitted':
      return 'verified'
    case 'MintSaved':
      return 'mint-saved'
    case 'MintSubmitted':
      return 'mint-submitted'
    case 'PreparedForMint':
      return 'bundle-ready'
    default:
      break
  }

  if (session.hubspotTicketId) {
    return 'submitted'
  }

  if (session.attestationRequestUniqueId || session.verificationTransactionSignature) {
    return 'verified'
  }

  if (session.mintTransactionSignature) {
    return 'mint-submitted'
  }

  if (session.expectedMintAddress || session.metadataUri) {
    return 'bundle-ready'
  }

  return 'created'
}

export function translateBackendPublicationSession(backendSession: Record<string, unknown>): PublicationSession {
  const stage = readStage(backendSession.stage)
  const hubspotTicketId = optionalString(backendSession.hubspotTicketId)
  const created = optionalString(backendSession.created)
  const updated = optionalString(backendSession.updated)

  return {
    attestationRequestUniqueId: optionalString(backendSession.attestationRequestUniqueId),
    checkpoint: resolveCheckpoint(backendSession, stage),
    created: created ?? new Date().toISOString(),
    error: optionalString(backendSession.lastError),
    hubspotTicketId,
    id: stringOr(backendSession.id, ''),
    ingestionSessionId: stringOr(backendSession.ingestionSessionId, ''),
    lastError: optionalString(backendSession.lastError),
    metadataUri: optionalString(backendSession.metadataUri),
    mintTransactionSignature: optionalString(backendSession.mintTransactionSignature),
    releaseId: stringOr(backendSession.releaseId, ''),
    releaseMintAddress: optionalString(backendSession.expectedMintAddress),
    stage,
    status: stage === 'Failed' ? 'failed' : stage === 'Submitted' || hubspotTicketId ? 'completed' : 'running',
    updated: updated ?? new Date().toISOString(),
    verificationTransactionSignature: optionalString(backendSession.verificationTransactionSignature),
    verifyTransactionSignature: optionalString(backendSession.verificationTransactionSignature),
  }
}

export function translateBackendIngestionSession(
  backendSession: Record<string, unknown>,
  bundle?: Record<string, unknown>,
  publicationSession?: Record<string, unknown>,
): PublicationIngestionSession {
  const sourceKind = stringOr(backendSession.sourceKind, 'portalUpload')
  const translatedPublicationSession = publicationSession
    ? translateBackendPublicationSession(publicationSession)
    : undefined
  const translatedBundle = bundle
    ? {
        ...mapBackendBundleToPublicationBundle(
          bundle,
          firstString(publicationSession, ['metadataUri']) || firstString(bundle, ['release.nftMetadataUri']) || '',
          inferPublicationSourceKind(sourceKind),
        ),
        ingestionSessionId: stringOr(backendSession.id, ''),
        publicationSessionId: stringOr(backendSession.publicationSessionId, translatedPublicationSession?.id || ''),
        releaseId: stringOr(backendSession.releaseId, firstString(bundle, ['release.id']) || ''),
      }
    : undefined

  return {
    androidPackage: optionalString(backendSession.androidPackage),
    createdAt: optionalString(backendSession.created) ?? undefined,
    dappId: stringOr(backendSession.dappId, ''),
    error: optionalString(backendSession.processingError),
    id: stringOr(backendSession.id, ''),
    idempotencyKey: stringOr(backendSession.idempotencyKey, ''),
    processingDetail: optionalString(backendSession.processingDetail),
    processingError: optionalString(backendSession.processingError),
    processingProgress:
      typeof backendSession.processingProgress === 'number' ? backendSession.processingProgress : null,
    processingStage: optionalString(backendSession.processingStage),
    publicationSessionId: stringOr(backendSession.publicationSessionId, translatedPublicationSession?.id ?? ''),
    releaseId:
      stringOr(
        backendSession.releaseId,
        translatedBundle?.releaseId ?? translatedPublicationSession?.releaseId ?? '',
      ) || null,
    sourceKind:
      sourceKind === 'externalUrl'
        ? 'externalUrl'
        : sourceKind === 'existingRelease'
          ? 'existingRelease'
          : 'portalUpload',
    status: translateIngestionStatus(backendSession.status),
    updatedAt: optionalString(backendSession.updated) ?? undefined,
    versionName: optionalString(backendSession.versionName),
    whatsNew: stringOr(backendSession.whatsNew, ''),
    ...(translatedBundle ? { bundle: translatedBundle } : {}),
    ...(translatedPublicationSession ? { publicationSession: translatedPublicationSession } : {}),
  }
}

function translateIngestionStatus(value: unknown): PublicationIngestionSession['status'] {
  switch (typeof value === 'string' ? value.toLowerCase() : '') {
    case 'failed':
      return 'failed'
    case 'ready':
      return 'ready'
    case 'processing':
      return 'processing'
    case 'queued':
      return 'queued'
    default:
      return 'created'
  }
}
