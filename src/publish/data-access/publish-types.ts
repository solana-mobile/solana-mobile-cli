import type { MessagePartialSigner, TransactionPartialSigner } from '@solana/kit'

export interface PublishCommandOptions {
  /** A local APK path or an HTTPS URL the portal downloads the APK from. */
  apk?: string
  apiKeyStdin?: boolean
  idempotencyKey?: string
  keypair?: string
  localDev?: boolean
  portalUrl?: string
  rpcUrl?: string
  verbose?: boolean
  whatsNew?: string
}

export interface PublishResumeCommandOptions {
  apiKeyStdin?: boolean
  keypair?: string
  localDev?: boolean
  portalUrl?: string
  releaseId?: string
  sessionId?: string
  verbose?: boolean
}

/** What the CLI hands the workflow: a local file to upload, or a URL the portal fetches itself. */
export type PublicationSource =
  | { fileName: string; filePath: string; kind: 'apk-file' }
  | { fileName?: string; kind: 'apk-url'; url: string }

/** The source shapes the portal's createIngestionSession procedure accepts. */
export type PortalIngestionSource =
  | {
      contentType?: string
      kind: 'portalUpload'
      releaseFileHash?: string
      releaseFileName: string
      releaseFileSize: number
      releaseFileUrl: string
    }
  | { apkUrl: string; kind: 'externalUrl'; releaseFileName?: string }
  | { kind: 'existingRelease'; sourceReleaseId: string }

export interface PortalUploadTargetInput {
  contentType: string
  fileExtension: string
  fileHash: string
}

export interface PortalUploadTarget {
  key: string
  providerId: string
  publicUrl: string
  /**
   * Set when `uploadUrl` writes to a staging key rather than to `key`. Such an upload only becomes
   * readable at `publicUrl` once it has been finalized.
   */
  stagingKey?: string
  uploadUrl: string
}

export type PortalFinalizeUploadInput = PortalUploadTargetInput & { stagingKey: string }

export interface PortalFinalizeUploadResult {
  key: string
  providerId: string
  publicUrl: string
  reused: boolean
}

export interface PublicationInstallFile {
  canonicalUrl?: string
  fileName?: string
  mimeType: string
  origin?: 'external' | 'portal'
  sha256?: string | null
  size: number
  uri: string
  url?: string
}

export interface PublicationMediaAsset {
  fileName?: string
  height?: number
  mimeType?: string
  purpose: 'banner' | 'featureGraphic' | 'icon' | 'screenshot'
  sha256?: string
  size?: number
  uri: string
  width?: number
}

export interface PublicationLegalBundle {
  copyrightUrl?: string | null
  licenseUrl?: string | null
  privacyPolicyUrl?: string | null
}

export interface PublicationLocalizedStrings {
  locale: string
  longDescription: string
  name: string
  newInVersion: string
  shortDescription: string
}

export interface PublicationMetadataBundle {
  installFile: PublicationInstallFile
  legal: PublicationLegalBundle
  locales: string[]
  localizedName: string
  localizedStrings: PublicationLocalizedStrings[]
  longDescription: string
  media: PublicationMediaAsset[]
  newInVersion: string
  publisherWebsite?: string | null
  releaseMetadataUri?: string | null
  shortDescription: string
  supportEmail?: string | null
  website?: string | null
}

export interface PublicationSignerAuthorityBundle {
  acceptedSignerRoles: Array<'payer' | 'publisher'>
  appMintAddress: string
  collectionAuthority: string
  dappId?: string
  dappWalletAddress: string
  feePayer?: string | null
  mintSigner?: string | null
  requiredSigner?: string
  sameSignerRequired: boolean
}

export type PublicationIngestionSessionStatus = 'created' | 'failed' | 'processing' | 'queued' | 'ready'

export type PublicationCheckpoint =
  | 'attested'
  | 'bundle-ready'
  | 'completed'
  | 'created'
  | 'mint-saved'
  | 'mint-submitted'
  | 'submitted'
  | 'verification-submitted'
  | 'verified'

export type PublicationSessionStage =
  | 'Attested'
  | 'Failed'
  | 'MintSaved'
  | 'MintSubmitted'
  | 'PreparedForMint'
  | 'Submitted'
  | 'VerificationSubmitted'
  | 'Verified'

export type PublicationSessionStatus = 'completed' | 'failed' | 'pending' | 'running'

export interface PublicationIngestionSession {
  androidPackage?: string | null
  bundle?: PublicationBundle
  createdAt?: string
  dappId?: string | null
  error?: string | null
  id: string
  idempotencyKey: string
  processingDetail?: string | null
  processingError?: string | null
  processingProgress?: number | null
  processingStage?: string | null
  publicationSession?: PublicationSession
  publicationSessionId?: string | null
  releaseId?: string | null
  sourceKind?: 'existingRelease' | 'externalUrl' | 'portalUpload'
  status: PublicationIngestionSessionStatus
  updatedAt?: string
  versionName?: string | null
  whatsNew: string
}

export interface PublicationSession {
  attestationRequestUniqueId?: string | null
  checkpoint?: PublicationCheckpoint
  created: string
  error?: string | null
  expectedMintAddress?: string | null
  hubspotTicketId?: string | null
  id: string
  ingestionSessionId?: string | null
  lastError?: string | null
  metadataUri?: string | null
  mintTransactionSignature?: string | null
  releaseId: string
  releaseMintAddress?: string | null
  stage?: PublicationSessionStage
  status?: PublicationSessionStatus
  updated: string
  verificationTransactionSignature?: string | null
  verifyTransactionSignature?: string | null
}

export interface PublicationBundle {
  dapp: {
    androidPackage: string
    appWebsite?: string | null
    bannerUrl?: string | null
    contactEmail?: string | null
    copyrightUrl?: string | null
    dappIconUrl?: string | null
    dappName: string
    dappPreviewUrls?: string[]
    description?: string | null
    editorsChoiceGraphicUrl?: string | null
    featureGraphicUrl?: string | null
    id: string
    languages?: string[]
    licenseUrl?: string | null
    nftMintAddress?: string | null
    privacyPolicyUrl?: string | null
    subtitle?: string | null
    supportEmail?: string | null
    walletAddress?: string | null
    website?: string | null
  }
  ingestionSessionId: string
  installFile: PublicationInstallFile
  metadata?: PublicationMetadataBundle
  publicationSessionId: string
  publisher: {
    email: string
    id: string
    name: string
    supportEmail?: string | null
    type: 'individual' | 'organization'
    website: string
  }
  release: {
    androidPackage: string
    certificateFingerprint?: string | null
    id?: string
    localizedName: string
    locales?: string[]
    longDescription?: string | null
    minSdkVersion?: number | null
    newInVersion: string
    nftMetadataUri?: string | null
    nftMintAddress?: string | null
    permissions?: string[]
    releaseFileHash?: string | null
    releaseFileName?: string
    releaseFileSize?: number
    releaseFileUrl?: string
    releaseMetadataUri?: string | null
    releaseMintAddress?: string | null
    releaseName?: string
    shortDescription?: string | null
    targetSdkVersion?: number | null
    versionCode: number
    versionName: string
  }
  releaseId: string
  signerAuthority: PublicationSignerAuthorityBundle
}

export interface PublicationPreparedReleaseTransaction {
  blockhash: string
  lastValidBlockHeight: number
  metadataUri: string
  mintAddress: string
  transaction: string
}

export interface PublicationPreparedVerifyCollectionTransaction {
  blockhash: string
  lastValidBlockHeight: number
  transaction: string
}

export interface PublicationCleanupReleaseResult {
  action: 'deleted' | 'preservedSubmitted'
  message: string
  releaseId: string
  success: boolean
}

export interface PublicationSubmitToStoreResult {
  hubspotTicketId?: string
  message: string
  success: boolean
}

/**
 * Signs portal transactions and the attestation message. Partial signers sign the bytes they are
 * given without modifying them; a kit `KeyPairSigner` satisfies this.
 */
export type PublicationSigner = MessagePartialSigner & TransactionPartialSigner

export interface PublicationAttestationBlockData {
  blockhash: string
  slot: number
}

/** The portal procedures the publication workflow calls. */
export interface PortalClient {
  cleanupRelease(input: { releaseId: string }): Promise<PublicationCleanupReleaseResult>
  createIngestionSession(input: {
    idempotencyKey: string
    source: PortalIngestionSource
    whatsNew: string
  }): Promise<PublicationIngestionSession>
  createUploadTarget(input: PortalUploadTargetInput): Promise<PortalUploadTarget>
  /** Used for presigned-URL uploads; defaults to the global fetch. */
  fetch?: typeof fetch
  finalizeUpload(input: PortalFinalizeUploadInput): Promise<PortalFinalizeUploadResult>
  getAttestationBlockData(): Promise<PublicationAttestationBlockData>
  getIngestionSession(input: { sessionId: string }): Promise<PublicationIngestionSession>
  getPublicationBundle(input: { releaseId: string }): Promise<PublicationBundle>
  getPublicationSession(input: { publicationSessionId?: string; releaseId?: string }): Promise<PublicationSession>
  markReleaseCollectionAsVerified(input: { releaseId: string }): Promise<{ releaseId: string; success: boolean }>
  prepareReleaseNftTransaction(input: {
    appMintAddress: string
    payerAddress: string
    publisherAddress: string
    releaseId: string
    releaseMetadataUri: string
    releaseName: string
  }): Promise<PublicationPreparedReleaseTransaction>
  prepareVerifyCollectionTransaction(input: {
    collectionAuthority: string
    collectionMintAddress: string
    dappId: string
    nftMintAddress: string
    payerAddress: string
  }): Promise<PublicationPreparedVerifyCollectionTransaction>
  saveReleaseNftData(input: {
    androidPackage: string
    appMintAddress: string
    metadataUri: string
    mintAddress: string
    ownerAddress: string
    releaseId: string
    releaseName: string
    releaseVersion: string
    transactionSignature: string
  }): Promise<{ mintAddress: string; releaseId: string; success: boolean }>
  submitSignedTransaction(input: {
    publicationSessionId?: string
    signedTransaction: string
  }): Promise<{ transactionSignature: string }>
  submitToStore(input: {
    attestation: { payload: string; requestUniqueId: string }
    releaseId: string
    whatsNew?: string
  }): Promise<PublicationSubmitToStoreResult>
}

export interface PublicationWorkflowResult {
  attestationRequestUniqueId?: string
  collectionMintAddress: string
  collectionTransactionSignature?: string
  hubspotTicketId?: string
  ingestionSessionId: string
  publicationBundle: PublicationBundle
  publicationSession: PublicationSession
  publicationSessionId: string
  releaseId: string
  releaseMintAddress: string
  releaseTransactionSignature?: string
}

/** The workflow steps, in the order they run. The progress UI groups them into phases. */
export type PublicationStep =
  | 'attestation.create'
  | 'bundle.load'
  | 'cleanup.recover'
  | 'cleanup.release'
  | 'ingestion.create'
  | 'ingestion.wait'
  | 'mint.prepare'
  | 'mint.save'
  | 'mint.submit'
  | 'session.load'
  | 'source.ready'
  | 'source.upload'
  | 'submit.store'
  | 'verify.prepare'
  | 'verify.submit'

export interface PublicationEvent {
  androidPackage?: string
  bytesTotal?: number
  bytesUploaded?: number
  error?: string
  fileName?: string
  hubspotTicketId?: string
  ingestionDetail?: string
  ingestionProgress?: number
  ingestionSessionId?: string
  mintAddress?: string
  publicationSessionId?: string
  releaseId?: string
  requestUniqueId?: string
  stage?: PublicationSessionStage
  status: 'complete' | 'running'
  step: PublicationStep
  transactionSignature?: string
  versionName?: string
}

/** Receives one event per workflow step transition and upload/ingestion progress update. */
export interface PublicationLogger {
  debug?: (message: string, event: PublicationEvent) => void
  info?: (message: string, event: PublicationEvent) => void
  warn?: (message: string, event: PublicationEvent) => void
}
