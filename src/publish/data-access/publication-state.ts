import { inferFileNameFromUrl } from './portal-files.ts'
import type {
  PublicationBundle,
  PublicationCheckpoint,
  PublicationSession,
  PublicationSessionStage,
  PublicationSessionStatus,
  PublicationSigner,
} from './publish-types.ts'

const CHECKPOINT_ORDER: PublicationCheckpoint[] = [
  'created',
  'bundle-ready',
  'mint-submitted',
  'mint-saved',
  'verification-submitted',
  'verified',
  'attested',
  'submitted',
  'completed',
]

export function checkpointAtLeast(checkpoint: PublicationCheckpoint, expected: PublicationCheckpoint): boolean {
  return CHECKPOINT_ORDER.indexOf(checkpoint) >= CHECKPOINT_ORDER.indexOf(expected)
}

const STAGE_CHECKPOINTS: Record<PublicationSessionStage, PublicationCheckpoint> = {
  Attested: 'attested',
  Failed: 'created',
  MintSaved: 'mint-saved',
  MintSubmitted: 'mint-submitted',
  PreparedForMint: 'bundle-ready',
  Submitted: 'submitted',
  VerificationSubmitted: 'verification-submitted',
  Verified: 'verified',
}

export function stageToCheckpoint(stage: PublicationSessionStage | undefined): PublicationCheckpoint {
  return stage ? STAGE_CHECKPOINTS[stage] : 'created'
}

function stageToStatus(stage: PublicationSessionStage | undefined): PublicationSessionStatus {
  switch (stage) {
    case undefined:
    case 'PreparedForMint':
      return 'pending'
    case 'Submitted':
      return 'completed'
    case 'Failed':
      return 'failed'
    default:
      return 'running'
  }
}

const CHECKPOINT_STAGES: Partial<Record<PublicationCheckpoint, PublicationSessionStage>> = {
  attested: 'Attested',
  completed: 'Submitted',
  'mint-saved': 'MintSaved',
  'mint-submitted': 'MintSubmitted',
  submitted: 'Submitted',
  'verification-submitted': 'VerificationSubmitted',
  verified: 'Verified',
}

function resolveStage(session: PublicationSession): PublicationSessionStage {
  if (session.stage) {
    return session.stage
  }

  if (session.status === 'failed') {
    return 'Failed'
  }

  if (session.status === 'completed') {
    return 'Submitted'
  }

  return (session.checkpoint && CHECKPOINT_STAGES[session.checkpoint]) || 'PreparedForMint'
}

/** Fills in the stage, checkpoint and status from whichever of them the portal reported. */
export function normalizePublicationSession(session: PublicationSession): PublicationSession {
  const stage = resolveStage(session)

  return {
    ...session,
    checkpoint: session.checkpoint ?? stageToCheckpoint(stage),
    releaseMintAddress: session.releaseMintAddress ?? session.expectedMintAddress ?? null,
    stage,
    status: session.status ?? stageToStatus(stage),
    verifyTransactionSignature: session.verifyTransactionSignature ?? session.verificationTransactionSignature ?? null,
  }
}

export function resolveReleaseMintAddress(bundle: PublicationBundle, session: PublicationSession): string | undefined {
  return (
    session.releaseMintAddress ??
    session.expectedMintAddress ??
    bundle.release.nftMintAddress ??
    bundle.release.releaseMintAddress ??
    undefined
  )
}

function buildMetadata(bundle: PublicationBundle): NonNullable<PublicationBundle['metadata']> {
  if (bundle.metadata) {
    return bundle.metadata
  }

  const { dapp, installFile, publisher, release } = bundle

  return {
    installFile: {
      canonicalUrl: installFile.canonicalUrl ?? installFile.uri,
      fileName: installFile.fileName ?? inferFileNameFromUrl(installFile.uri),
      mimeType: installFile.mimeType,
      origin: 'portal',
      sha256: installFile.sha256 ?? null,
      size: installFile.size,
      uri: installFile.uri,
      url: installFile.uri,
    },
    legal: {
      copyrightUrl: dapp.copyrightUrl ?? null,
      licenseUrl: dapp.licenseUrl ?? null,
      privacyPolicyUrl: dapp.privacyPolicyUrl ?? null,
    },
    locales: dapp.languages ?? [],
    localizedName: release.localizedName ?? release.releaseName ?? dapp.dappName,
    localizedStrings: [],
    longDescription: dapp.description ?? '',
    media: [],
    newInVersion: release.newInVersion,
    publisherWebsite: publisher.website,
    releaseMetadataUri: release.releaseMetadataUri ?? release.nftMetadataUri ?? null,
    shortDescription: dapp.subtitle ?? '',
    supportEmail: publisher.supportEmail ?? dapp.supportEmail ?? null,
    website: dapp.website ?? dapp.appWebsite ?? null,
  }
}

export function normalizePublicationBundle(bundle: PublicationBundle): PublicationBundle {
  return { ...bundle, metadata: buildMetadata(bundle), releaseId: bundle.releaseId || bundle.release.id || '' }
}

export function withPublicationBundleIdentifiers(
  bundle: PublicationBundle,
  identifiers: { ingestionSessionId?: string | null; publicationSessionId?: string | null; releaseId?: string | null },
): PublicationBundle {
  return {
    ...bundle,
    ingestionSessionId: bundle.ingestionSessionId || identifiers.ingestionSessionId || '',
    publicationSessionId: bundle.publicationSessionId || identifiers.publicationSessionId || '',
    releaseId: bundle.releaseId || bundle.release.id || identifiers.releaseId || '',
  }
}

function getReleaseMetadataUri(bundle: PublicationBundle, session?: PublicationSession): string | null {
  return (
    session?.metadataUri ??
    bundle.release.releaseMetadataUri ??
    bundle.release.nftMetadataUri ??
    bundle.metadata?.releaseMetadataUri ??
    null
  )
}

export function hasResolvableReleaseMetadataUri(bundle: PublicationBundle, session?: PublicationSession): boolean {
  return Boolean(getReleaseMetadataUri(bundle, session))
}

export function resolveReleaseMetadataUri(bundle: PublicationBundle, session?: PublicationSession): string {
  const uri = getReleaseMetadataUri(bundle, session)

  if (!uri) {
    throw new Error('Publication bundle did not include a release metadata URI')
  }

  return uri
}

export function resolvePublicationSignerAddress(bundle: PublicationBundle): string {
  const { collectionAuthority, dappWalletAddress, requiredSigner } = bundle.signerAuthority
  return dappWalletAddress || requiredSigner || collectionAuthority
}

export function resolveReleaseDisplayName(bundle: PublicationBundle): string {
  return bundle.release.localizedName || bundle.release.releaseName || bundle.dapp.dappName
}

export function resolvePublicationFeePayer(bundle: PublicationBundle, signer: PublicationSigner): string {
  return bundle.signerAuthority.feePayer ?? signer.address
}

export function validatePublicationBundle(bundle: PublicationBundle): void {
  const normalized = normalizePublicationBundle(bundle)
  const requiredFields: Array<[string, unknown]> = [
    ['releaseId', normalized.releaseId],
    ['publicationSessionId', normalized.publicationSessionId],
    ['ingestionSessionId', normalized.ingestionSessionId],
    ['androidPackage', normalized.release.androidPackage],
    ['release.localizedName', normalized.release.localizedName ?? normalized.release.releaseName],
    ['versionName', normalized.release.versionName],
    ['appMintAddress', normalized.signerAuthority.appMintAddress],
    ['dappWalletAddress', normalized.signerAuthority.dappWalletAddress],
    ['collectionAuthority', normalized.signerAuthority.collectionAuthority],
    ['acceptedSignerRoles', normalized.signerAuthority.acceptedSignerRoles],
    ['metadata.localizedName', normalized.metadata?.localizedName],
    ['shortDescription', normalized.metadata?.shortDescription],
    ['longDescription', normalized.metadata?.longDescription],
    ['newInVersion', normalized.metadata?.newInVersion],
    ['installFile.uri', normalized.installFile.uri],
    ['installFile.mimeType', normalized.installFile.mimeType],
  ]

  const missing = requiredFields.filter(([, value]) => {
    if (typeof value === 'string') {
      return value.trim().length === 0
    }

    if (Array.isArray(value)) {
      return value.length === 0
    }

    return value === undefined || value === null
  })

  if (missing.length > 0) {
    throw new Error(`Publication bundle is missing required fields: ${missing.map(([field]) => field).join(', ')}`)
  }
}
