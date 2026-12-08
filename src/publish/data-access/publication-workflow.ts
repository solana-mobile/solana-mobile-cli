import { randomUUID } from 'node:crypto'
import { createAttestationPayload, type PublicationAttestationResult } from './publication-attestation.ts'
import { signSerializedTransaction } from './publication-signer.ts'
import { preparePublicationSource } from './publication-source.ts'
import {
  checkpointAtLeast,
  hasResolvableReleaseMetadataUri,
  normalizePublicationBundle,
  normalizePublicationSession,
  resolvePublicationFeePayer,
  resolvePublicationSignerAddress,
  resolveReleaseDisplayName,
  resolveReleaseMetadataUri,
  resolveReleaseMintAddress,
  stageToCheckpoint,
  validatePublicationBundle,
  withPublicationBundleIdentifiers,
} from './publication-state.ts'
import type {
  PortalClient,
  PublicationBundle,
  PublicationCheckpoint,
  PublicationIngestionSession,
  PublicationLogger,
  PublicationSession,
  PublicationSigner,
  PublicationSource,
  PublicationWorkflowResult,
} from './publish-types.ts'

export interface PublicationWorkflowOptions {
  logger?: PublicationLogger
  /** How many times the ingestion session is polled before giving up. */
  maxPollAttempts?: number
  pollIntervalMs?: number
  sleep?: (ms: number) => Promise<void>
}

export interface StartPublicationInput {
  idempotencyKey?: string
  signer: PublicationSigner
  source: PublicationSource
  whatsNew: string
}

export interface ResumePublicationInput {
  publicationSessionId?: string
  releaseId?: string
  signer: PublicationSigner
}

type ResolvedWorkflowOptions = Required<Omit<PublicationWorkflowOptions, 'logger'>> & { logger?: PublicationLogger }

const DEFAULT_POLL_INTERVAL_MS = 2500
// Large APK ingestion can take tens of minutes once upload, managed-storage download, hashing, aapt2 and
// apksigner are included; the default wait matches the portal queue headroom (45 minutes).
const DEFAULT_MAX_POLL_ATTEMPTS = 1080

function isReady(session: PublicationIngestionSession): boolean {
  return session.status === 'ready'
}

function ingestionProgress(session: PublicationIngestionSession): number | undefined {
  if (typeof session.processingProgress === 'number' && Number.isFinite(session.processingProgress)) {
    return Math.max(0, Math.min(100, session.processingProgress))
  }

  return undefined
}

function ingestionDetail(session: PublicationIngestionSession): string | undefined {
  const detail = session.processingDetail?.trim() || session.processingStage?.trim()

  if (detail) {
    return detail
  }

  switch (session.status) {
    case 'created':
      return 'Portal ingestion request created'
    case 'queued':
      return 'Portal ingestion queued'
    case 'processing':
      return 'Portal is processing the APK'
    case 'ready':
      return 'Portal ingestion is ready'
    default:
      return undefined
  }
}

async function waitForIngestionSessionReady(
  client: PortalClient,
  ingestionSessionId: string,
  options: ResolvedWorkflowOptions,
): Promise<PublicationIngestionSession> {
  const { logger } = options
  logger?.info?.('Waiting for the portal to process the APK', {
    ingestionSessionId,
    status: 'running',
    step: 'ingestion.wait',
  })

  let previous: string | undefined

  for (let attempt = 1; attempt <= options.maxPollAttempts; attempt += 1) {
    const session = await client.getIngestionSession({ sessionId: ingestionSessionId })

    if (session.status === 'failed') {
      throw new Error(
        session.error || session.processingError || 'Publication ingestion failed before the bundle was ready',
      )
    }

    const snapshot = JSON.stringify([
      session.status,
      session.processingProgress,
      session.processingStage,
      session.processingDetail,
    ])
    const detail = ingestionDetail(session)

    if (snapshot !== previous && detail) {
      previous = snapshot
      logger?.info?.(detail, {
        androidPackage: session.androidPackage ?? undefined,
        ingestionDetail: detail,
        ingestionProgress: ingestionProgress(session),
        ingestionSessionId,
        publicationSessionId: session.publicationSessionId ?? undefined,
        releaseId: session.releaseId ?? undefined,
        status: 'running',
        step: 'ingestion.wait',
        versionName: session.versionName ?? undefined,
      })
    }

    if (isReady(session)) {
      logger?.info?.('Portal processed the APK', {
        androidPackage: session.androidPackage ?? undefined,
        ingestionDetail: detail,
        ingestionProgress: 100,
        ingestionSessionId,
        publicationSessionId: session.publicationSessionId ?? undefined,
        releaseId: session.releaseId ?? undefined,
        status: 'complete',
        step: 'ingestion.wait',
        versionName: session.versionName ?? undefined,
      })
      return session
    }

    await options.sleep(options.pollIntervalMs)
  }

  throw new Error(`Timed out waiting for ingestion session ${ingestionSessionId} to become ready`)
}

async function loadPublicationSession(
  client: PortalClient,
  input: {
    completeMessage: string
    existingSession?: PublicationSession
    publicationSessionId?: string | null
    releaseId?: string
    startMessage: string
  },
  logger?: PublicationLogger,
): Promise<PublicationSession> {
  logger?.info?.(input.startMessage, {
    publicationSessionId: input.publicationSessionId ?? undefined,
    releaseId: input.releaseId,
    status: 'running',
    step: 'session.load',
  })

  let session = input.existingSession
  if (!session) {
    if (!input.publicationSessionId && !input.releaseId) {
      throw new Error('releaseId is required when publicationSessionId is absent')
    }

    session = normalizePublicationSession(
      await client.getPublicationSession(
        input.publicationSessionId
          ? { publicationSessionId: input.publicationSessionId }
          : { releaseId: input.releaseId as string },
      ),
    )
  }

  logger?.info?.(input.completeMessage, {
    publicationSessionId: session.id,
    releaseId: session.releaseId,
    stage: session.stage,
    status: 'complete',
    step: 'session.load',
  })

  return session
}

async function loadPublicationBundle(
  client: PortalClient,
  input: {
    existingBundle?: PublicationBundle | null
    existingSession?: PublicationSession
    ingestionSessionId?: string | null
    publicationSessionId?: string | null
    releaseId: string
  },
  logger?: PublicationLogger,
): Promise<PublicationBundle> {
  logger?.info?.('Loading the publication bundle', {
    releaseId: input.releaseId,
    status: 'running',
    step: 'bundle.load',
  })

  const bundle =
    input.existingBundle && hasResolvableReleaseMetadataUri(input.existingBundle, input.existingSession)
      ? input.existingBundle
      : withPublicationBundleIdentifiers(
          normalizePublicationBundle(await client.getPublicationBundle({ releaseId: input.releaseId })),
          {
            ingestionSessionId: input.ingestionSessionId ?? null,
            publicationSessionId: input.publicationSessionId ?? null,
            releaseId: input.releaseId,
          },
        )

  validatePublicationBundle(bundle)

  logger?.info?.('Publication bundle loaded', {
    androidPackage: bundle.release.androidPackage,
    releaseId: input.releaseId,
    status: 'complete',
    step: 'bundle.load',
    versionName: bundle.release.versionName,
  })

  return bundle
}

interface ExecutionContext {
  bundle: PublicationBundle
  checkpoint: PublicationCheckpoint
  client: PortalClient
  logger?: PublicationLogger
  payerAddress: string
  publisherAddress: string
  releaseMetadataUri: string
  session: PublicationSession
  signer: PublicationSigner
}

interface ExecutionState {
  attestation?: PublicationAttestationResult
  collectionTransactionSignature?: string
  hubspotTicketId?: string
  releaseMintAddress?: string
  releaseTransactionSignature?: string
}

async function submitReleaseMintIfNeeded(context: ExecutionContext, state: ExecutionState) {
  if (checkpointAtLeast(context.checkpoint, 'mint-submitted')) {
    return
  }

  const { bundle, client, logger, session } = context
  const ids = { publicationSessionId: session.id, releaseId: bundle.releaseId }
  logger?.info?.('Preparing the release NFT transaction', { ...ids, status: 'running', step: 'mint.prepare' })

  const prepared = await client.prepareReleaseNftTransaction({
    appMintAddress: bundle.signerAuthority.appMintAddress,
    payerAddress: context.payerAddress,
    publisherAddress: context.publisherAddress,
    releaseId: bundle.releaseId,
    releaseMetadataUri: context.releaseMetadataUri,
    releaseName: resolveReleaseDisplayName(bundle),
  })

  state.releaseMintAddress = prepared.mintAddress
  const signedTransaction = await signSerializedTransaction(context.signer, prepared.transaction, {
    expectedAppMintAddress: bundle.signerAuthority.appMintAddress,
    expectedBlockhash: prepared.blockhash,
    expectedFeePayerAddress: context.payerAddress,
    expectedMintAddress: prepared.mintAddress,
    expectedSignerAddress: context.publisherAddress,
    kind: 'release-mint',
  })

  logger?.info?.('Submitting the release NFT transaction', {
    ...ids,
    mintAddress: prepared.mintAddress,
    status: 'running',
    step: 'mint.submit',
  })
  const submitted = await client.submitSignedTransaction({ publicationSessionId: session.id, signedTransaction })
  state.releaseTransactionSignature = submitted.transactionSignature

  logger?.info?.('Release NFT transaction submitted', {
    ...ids,
    mintAddress: prepared.mintAddress,
    status: 'complete',
    step: 'mint.submit',
    transactionSignature: submitted.transactionSignature,
  })
}

async function saveReleaseMintIfNeeded(context: ExecutionContext, state: ExecutionState) {
  if (checkpointAtLeast(context.checkpoint, 'mint-saved')) {
    return
  }

  const { bundle, client, logger, session } = context
  const mintAddress =
    session.releaseMintAddress ??
    session.expectedMintAddress ??
    bundle.release.releaseMintAddress ??
    state.releaseMintAddress

  if (!mintAddress) {
    throw new Error('Publication bundle did not include a release mint address')
  }

  if (!state.releaseTransactionSignature) {
    throw new Error('Release transaction signature is missing')
  }

  const ids = { mintAddress, publicationSessionId: session.id, releaseId: bundle.releaseId }
  logger?.info?.('Saving the release NFT data', { ...ids, status: 'running', step: 'mint.save' })

  await client.saveReleaseNftData({
    androidPackage: bundle.release.androidPackage,
    appMintAddress: bundle.signerAuthority.appMintAddress,
    metadataUri: context.releaseMetadataUri,
    mintAddress,
    ownerAddress: context.publisherAddress,
    releaseId: bundle.releaseId,
    releaseName: resolveReleaseDisplayName(bundle),
    releaseVersion: bundle.release.versionName,
    transactionSignature: state.releaseTransactionSignature,
  })

  state.releaseMintAddress = mintAddress
  logger?.info?.('Release NFT minted', { ...ids, status: 'complete', step: 'mint.save' })
}

async function verifyReleaseCollectionIfNeeded(context: ExecutionContext, state: ExecutionState) {
  if (checkpointAtLeast(context.checkpoint, 'verification-submitted')) {
    return
  }

  if (!state.releaseMintAddress) {
    throw new Error('Publication bundle did not include a release mint address for collection verification')
  }

  const { bundle, client, logger, session } = context
  const ids = { mintAddress: state.releaseMintAddress, publicationSessionId: session.id, releaseId: bundle.releaseId }
  logger?.info?.('Preparing the collection verification transaction', {
    ...ids,
    status: 'running',
    step: 'verify.prepare',
  })

  const prepared = await client.prepareVerifyCollectionTransaction({
    collectionAuthority: bundle.signerAuthority.collectionAuthority,
    collectionMintAddress: bundle.signerAuthority.appMintAddress,
    dappId: bundle.signerAuthority.dappId || bundle.dapp.id,
    nftMintAddress: state.releaseMintAddress,
    payerAddress: context.payerAddress,
  })

  const signedTransaction = await signSerializedTransaction(context.signer, prepared.transaction, {
    expectedBlockhash: prepared.blockhash,
    expectedCollectionAuthority: bundle.signerAuthority.collectionAuthority,
    expectedCollectionMintAddress: bundle.signerAuthority.appMintAddress,
    expectedFeePayerAddress: context.payerAddress,
    expectedNftMintAddress: state.releaseMintAddress,
    expectedSignerAddress: context.publisherAddress,
    kind: 'verify-collection',
  })

  logger?.info?.('Submitting the collection verification transaction', {
    ...ids,
    status: 'running',
    step: 'verify.submit',
  })
  const submitted = await client.submitSignedTransaction({ publicationSessionId: session.id, signedTransaction })
  state.collectionTransactionSignature = submitted.transactionSignature

  await client.markReleaseCollectionAsVerified({ releaseId: bundle.releaseId })

  logger?.info?.('Release added to the app collection', {
    ...ids,
    status: 'complete',
    step: 'verify.submit',
    transactionSignature: submitted.transactionSignature,
  })
}

async function attestAndSubmitIfNeeded(context: ExecutionContext, state: ExecutionState) {
  if (checkpointAtLeast(context.checkpoint, 'submitted')) {
    return
  }

  const { bundle, client, logger, session } = context
  const ids = { publicationSessionId: session.id, releaseId: bundle.releaseId }
  logger?.info?.('Creating the attestation', { ...ids, status: 'running', step: 'attestation.create' })

  state.attestation = await createAttestationPayload(await client.getAttestationBlockData(), context.signer)

  logger?.info?.('Attestation created', {
    ...ids,
    requestUniqueId: state.attestation.requestUniqueId,
    status: 'complete',
    step: 'attestation.create',
  })
  logger?.info?.('Submitting the release for review', { ...ids, status: 'running', step: 'submit.store' })

  const submission = await client.submitToStore({
    attestation: { payload: state.attestation.payload, requestUniqueId: state.attestation.requestUniqueId },
    releaseId: bundle.releaseId,
    whatsNew: bundle.release.newInVersion,
  })

  state.hubspotTicketId = submission.hubspotTicketId ?? state.hubspotTicketId
  logger?.info?.('Release submitted for review', {
    ...ids,
    hubspotTicketId: state.hubspotTicketId,
    status: 'complete',
    step: 'submit.store',
  })
}

/** Runs every step the session has not reached yet: mint, save, verify the collection, attest, submit. */
async function runPublicationSteps(
  client: PortalClient,
  bundle: PublicationBundle,
  signer: PublicationSigner,
  session: PublicationSession,
  logger?: PublicationLogger,
): Promise<PublicationWorkflowResult> {
  const normalizedBundle = normalizePublicationBundle(bundle)
  const normalizedSession = normalizePublicationSession(session)
  validatePublicationBundle(normalizedBundle)

  const publisherAddress = resolvePublicationSignerAddress(normalizedBundle)
  if (signer.address !== publisherAddress) {
    throw new Error(
      `Publication signer mismatch. Expected ${publisherAddress}; received ${signer.address}. Pass the keypair of the wallet that owns the app in the portal.`,
    )
  }

  if (normalizedSession.stage === 'Failed') {
    throw new Error(normalizedSession.lastError || normalizedSession.error || 'Publication session failed')
  }

  const state: ExecutionState = {
    collectionTransactionSignature:
      normalizedSession.verifyTransactionSignature ?? normalizedSession.verificationTransactionSignature ?? undefined,
    hubspotTicketId: normalizedSession.hubspotTicketId ?? undefined,
    releaseMintAddress: resolveReleaseMintAddress(normalizedBundle, normalizedSession),
    releaseTransactionSignature: normalizedSession.mintTransactionSignature ?? undefined,
  }
  const context: ExecutionContext = {
    bundle: normalizedBundle,
    checkpoint: normalizedSession.checkpoint ?? stageToCheckpoint(normalizedSession.stage),
    client,
    logger,
    payerAddress: resolvePublicationFeePayer(normalizedBundle, signer),
    publisherAddress,
    releaseMetadataUri: resolveReleaseMetadataUri(normalizedBundle, normalizedSession),
    session: normalizedSession,
    signer,
  }

  await submitReleaseMintIfNeeded(context, state)
  await saveReleaseMintIfNeeded(context, state)
  await verifyReleaseCollectionIfNeeded(context, state)
  await attestAndSubmitIfNeeded(context, state)

  if (!state.releaseMintAddress) {
    throw new Error('Publication session did not resolve a release mint address')
  }

  return {
    attestationRequestUniqueId:
      state.attestation?.requestUniqueId ?? normalizedSession.attestationRequestUniqueId ?? undefined,
    collectionMintAddress: normalizedBundle.signerAuthority.appMintAddress,
    collectionTransactionSignature: state.collectionTransactionSignature,
    hubspotTicketId: state.hubspotTicketId,
    ingestionSessionId: normalizedSession.ingestionSessionId || normalizedBundle.ingestionSessionId || '',
    publicationBundle: normalizedBundle,
    publicationSession: normalizedSession,
    publicationSessionId: normalizedSession.id || normalizedBundle.publicationSessionId || '',
    releaseId: normalizedBundle.releaseId || normalizedSession.releaseId || '',
    releaseMintAddress: state.releaseMintAddress,
    releaseTransactionSignature: state.releaseTransactionSignature,
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

/** After a failure, loads the release's final state from the portal and finishes whatever is left. */
async function recoverPublicationResult(
  client: PortalClient,
  releaseId: string,
  signer: PublicationSigner,
  logger?: PublicationLogger,
): Promise<PublicationWorkflowResult> {
  logger?.info?.('Recovering the final publication state', { releaseId, status: 'running', step: 'cleanup.recover' })

  const session = normalizePublicationSession(await client.getPublicationSession({ releaseId }))
  const bundle = withPublicationBundleIdentifiers(
    normalizePublicationBundle(await client.getPublicationBundle({ releaseId })),
    { ingestionSessionId: session.ingestionSessionId ?? null, publicationSessionId: session.id, releaseId },
  )

  logger?.info?.('Recovered the final publication state', {
    publicationSessionId: session.id,
    releaseId,
    stage: session.stage,
    status: 'complete',
    step: 'cleanup.recover',
  })

  return runPublicationSteps(client, bundle, signer, session, logger)
}

export function createPublicationWorkflow(client: PortalClient, options: PublicationWorkflowOptions = {}) {
  const resolved: ResolvedWorkflowOptions = {
    logger: options.logger,
    maxPollAttempts: options.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS,
    pollIntervalMs: options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  }
  const { logger } = resolved

  return {
    /** Picks a publication up from its last checkpoint, by publication session id or release id. */
    async resumePublication(input: ResumePublicationInput): Promise<PublicationWorkflowResult> {
      if (!input.publicationSessionId && !input.releaseId) {
        throw new Error('A publication session id or release id is required to resume a publication')
      }

      const session = await loadPublicationSession(
        client,
        {
          completeMessage: 'Existing publication session loaded',
          publicationSessionId: input.publicationSessionId ?? null,
          releaseId: input.releaseId,
          startMessage: 'Loading the existing publication session',
        },
        logger,
      )
      const bundle = await loadPublicationBundle(
        client,
        {
          ingestionSessionId: session.ingestionSessionId ?? null,
          publicationSessionId: session.id,
          releaseId: session.releaseId,
        },
        logger,
      )

      return runPublicationSteps(client, bundle, input.signer, session, logger)
    },

    /**
     * Publishes a new release: uploads or references the APK, waits for the portal to process it, then
     * runs the signing steps. A failure after the portal created a release rolls that release back,
     * unless it was already submitted, in which case the final state is recovered instead.
     */
    async startPublication(input: StartPublicationInput): Promise<PublicationWorkflowResult> {
      let createdReleaseId: string | undefined
      let createdIngestionSessionId: string | undefined

      try {
        const source = await preparePublicationSource(client, input.source, logger)

        logger?.info?.('Creating the ingestion session', { status: 'running', step: 'ingestion.create' })
        const ingestionSession = await client.createIngestionSession({
          idempotencyKey: input.idempotencyKey ?? randomUUID(),
          source,
          whatsNew: input.whatsNew,
        })

        createdReleaseId = ingestionSession.releaseId ?? ingestionSession.bundle?.releaseId ?? undefined
        createdIngestionSessionId = ingestionSession.id?.trim()
        if (!createdIngestionSessionId) {
          throw new Error('Portal createIngestionSession did not return an ingestion session id')
        }

        logger?.info?.('Ingestion session created', {
          ingestionSessionId: createdIngestionSessionId,
          releaseId: createdReleaseId,
          status: 'complete',
          step: 'ingestion.create',
        })

        const readySession = await waitForIngestionSessionReady(client, createdIngestionSessionId, resolved)
        const releaseId = readySession.releaseId ?? readySession.bundle?.releaseId ?? undefined
        if (!releaseId) {
          throw new Error('Publication ingestion completed without a release identifier')
        }

        createdReleaseId = releaseId
        const readyPublicationSession = readySession.publicationSession
          ? normalizePublicationSession(readySession.publicationSession)
          : undefined
        const readyBundle = readySession.bundle
          ? withPublicationBundleIdentifiers(normalizePublicationBundle(readySession.bundle), {
              ingestionSessionId: readySession.id,
              publicationSessionId: readySession.publicationSessionId ?? null,
              releaseId,
            })
          : null

        const bundle = await loadPublicationBundle(
          client,
          {
            existingBundle: readyBundle,
            existingSession: readyPublicationSession,
            ingestionSessionId: readySession.id,
            publicationSessionId: readySession.publicationSessionId ?? null,
            releaseId,
          },
          logger,
        )
        const session = await loadPublicationSession(
          client,
          {
            completeMessage: 'Publication session loaded',
            existingSession: readyPublicationSession,
            publicationSessionId: readySession.publicationSessionId ?? null,
            releaseId,
            startMessage: 'Loading the publication session',
          },
          logger,
        )

        return await runPublicationSteps(client, bundle, input.signer, session, logger)
      } catch (error) {
        const failure = toError(error)

        if (!createdReleaseId && createdIngestionSessionId) {
          try {
            const failed = await client.getIngestionSession({ sessionId: createdIngestionSessionId })
            createdReleaseId = failed.releaseId ?? failed.bundle?.releaseId ?? undefined
          } catch {
            // The original error is the one worth reporting.
          }
        }

        if (!createdReleaseId) {
          throw failure
        }

        try {
          logger?.warn?.('Rolling back the failed release', {
            error: failure.message,
            releaseId: createdReleaseId,
            status: 'running',
            step: 'cleanup.release',
          })
          const cleanup = await client.cleanupRelease({ releaseId: createdReleaseId })

          logger?.info?.(
            cleanup.action === 'deleted'
              ? 'Failed release cleaned up'
              : 'The release was already submitted, so it is kept',
            { releaseId: createdReleaseId, status: 'complete', step: 'cleanup.release' },
          )

          if (cleanup.action === 'preservedSubmitted') {
            return await recoverPublicationResult(client, createdReleaseId, input.signer, logger)
          }
        } catch (cleanupError) {
          throw new Error(
            `${failure.message} Cleanup also failed for release ${createdReleaseId}: ${toError(cleanupError).message}`,
          )
        }

        throw failure
      }
    },
  }
}
