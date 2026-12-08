import { createHash } from 'node:crypto'
import { readMediaDimensions } from './media-dimensions.ts'
import { ensureHttpsUrl, inferFileNameFromUrl, inferMimeType, inferUploadFileExtension } from './portal-files.ts'
import { finalizeUploadedFile, uploadBytes } from './portal-http.ts'
import { firstString } from './portal-records.ts'
import type { PortalSourceKind } from './portal-translators.ts'
import type {
  PortalFinalizeUploadInput,
  PortalFinalizeUploadResult,
  PortalUploadTarget,
  PortalUploadTargetInput,
  PublicationBundle,
} from './publish-types.ts'

const NFT_SCHEMA_VERSION = '0.4.0'
/** Media already on the dApp Store's public bucket is referenced as is instead of being copied. */
const R2_PUBLIC_HOSTS = ['r2.solanamobiledappstore.com', 'r2-staging.solanamobiledappstore.com']

export interface RemoteFilePayload {
  data: string
  fileName: string
  mimeType: string
}

/** The portal procedures the metadata builder needs: fetch the app's media and upload copies of it. */
export interface ReleaseMetadataPortalClient {
  createUploadTarget(input: PortalUploadTargetInput): Promise<PortalUploadTarget>
  fetch?: typeof fetch
  fetchRemoteFile(input: { expectedMimeType?: string; fileName?: string; url: string }): Promise<RemoteFilePayload>
  finalizeUpload(input: PortalFinalizeUploadInput): Promise<PortalFinalizeUploadResult>
}

type MediaPurpose = 'banner' | 'featureGraphic' | 'icon' | 'screenshot'

interface MediaItem {
  height: number
  mime: string
  purpose: MediaPurpose
  sha256: string
  uri: string
  width: number
}

function isR2PublicUrl(url: string): boolean {
  try {
    return R2_PUBLIC_HOSTS.includes(new URL(url).hostname.toLowerCase())
  } catch {
    return false
  }
}

function normalizeOptionalUrl(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? ensureHttpsUrl(trimmed) : undefined
}

/** Fetches one media file through the portal, measures it, and mirrors it to the public bucket when needed. */
async function resolveMediaItem(
  client: ReleaseMetadataPortalClient,
  input: { defaultMimeType?: string; fallbackFileName: string; purpose: MediaPurpose; uri: string },
): Promise<MediaItem> {
  const resolvedUri = ensureHttpsUrl(input.uri)
  let remoteFile: RemoteFilePayload

  try {
    remoteFile = await client.fetchRemoteFile({ fileName: input.fallbackFileName, url: resolvedUri })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Failed to fetch ${input.purpose} media from ${resolvedUri}: ${message}`)
  }

  const fileBytes = new Uint8Array(Buffer.from(remoteFile.data, 'base64'))
  if (fileBytes.byteLength === 0) {
    throw new Error(`Remote media file is empty: ${resolvedUri}`)
  }

  const fileName = remoteFile.fileName || input.fallbackFileName
  const mime =
    remoteFile.mimeType?.split(';')[0]?.trim().toLowerCase() || input.defaultMimeType || inferMimeType(fileName)
  const sha256 = createHash('sha256').update(fileBytes).digest('hex')
  const { height, width } = readMediaDimensions(fileBytes, mime, fileName)

  if (isR2PublicUrl(resolvedUri)) {
    return { height, mime, purpose: input.purpose, sha256, uri: resolvedUri, width }
  }

  const uploadInput = { contentType: mime, fileExtension: inferUploadFileExtension(fileName, mime), fileHash: sha256 }
  const uploadTarget = await client.createUploadTarget(uploadInput)

  if (!uploadTarget.uploadUrl || !uploadTarget.publicUrl) {
    throw new Error(`The portal did not return a valid upload target for ${input.purpose}.`)
  }

  await uploadBytes(uploadTarget.uploadUrl, fileBytes, mime, client.fetch)
  const uri = await finalizeUploadedFile((request) => client.finalizeUpload(request), uploadTarget, uploadInput)

  return { height, mime, purpose: input.purpose, sha256, uri, width }
}

/**
 * Builds the release NFT metadata document (dApp Store schema 0.4.0) from the publication bundle. Every
 * media file is fetched through the portal, measured, and served from the public bucket.
 */
export async function buildReleaseMetadataDocument(
  client: ReleaseMetadataPortalClient,
  bundle: PublicationBundle,
  sourceKind: PortalSourceKind,
): Promise<Record<string, unknown>> {
  const { dapp, metadata, publisher, release, signerAuthority } = bundle
  const releaseName = (
    metadata?.localizedName ||
    release.localizedName ||
    release.releaseName ||
    dapp.dappName ||
    'Release update'
  )
    .trim()
    .slice(0, 32)
  const shortDescription = metadata?.shortDescription || release.shortDescription || dapp.subtitle || 'Release NFT'
  const longDescription = metadata?.longDescription || release.longDescription || dapp.description || shortDescription
  const newInVersion = metadata?.newInVersion || release.newInVersion || ''
  const publisherAddress =
    signerAuthority.dappWalletAddress || signerAuthority.collectionAuthority || dapp.walletAddress || ''
  const publisherWebsite = normalizeOptionalUrl(
    metadata?.publisherWebsite || publisher.website || dapp.appWebsite || dapp.website,
  )
  const publisherContact = publisher.email || dapp.contactEmail || dapp.supportEmail || ''
  const publisherSupportEmail =
    publisher.supportEmail || metadata?.supportEmail || dapp.supportEmail || dapp.contactEmail || publisherContact

  const iconUri = dapp.dappIconUrl || ''
  if (!iconUri) {
    throw new Error('Publication bundle did not include a public app icon URL.')
  }

  const installUri = bundle.installFile.uri || release.releaseFileUrl || ''
  const locales = firstNonEmpty([release.locales, metadata?.locales, dapp.languages]) ?? ['en-US']
  const featureGraphicUri = firstString(bundle, ['dapp.editorsChoiceGraphicUrl', 'dapp.featureGraphicUrl']) || ''

  const iconMedia = await resolveMediaItem(client, {
    defaultMimeType: 'image/png',
    fallbackFileName: 'release-icon.png',
    purpose: 'icon',
    uri: iconUri,
  })
  const media: MediaItem[] = [iconMedia]

  for (const [index, previewUri] of (dapp.dappPreviewUrls ?? []).entries()) {
    media.push(
      await resolveMediaItem(client, {
        fallbackFileName: `release-screenshot-${index + 1}`,
        purpose: 'screenshot',
        uri: previewUri,
      }),
    )
  }

  if (dapp.bannerUrl) {
    media.push(
      await resolveMediaItem(client, {
        defaultMimeType: inferMimeType(inferFileNameFromUrl(dapp.bannerUrl)),
        fallbackFileName: 'release-banner.png',
        purpose: 'banner',
        uri: dapp.bannerUrl,
      }),
    )
  }

  if (featureGraphicUri) {
    media.push(
      await resolveMediaItem(client, {
        defaultMimeType: inferMimeType(inferFileNameFromUrl(featureGraphicUri)),
        fallbackFileName: 'release-feature-graphic.png',
        purpose: 'featureGraphic',
        uri: featureGraphicUri,
      }),
    )
  }

  const licenseUrl = normalizeOptionalUrl(metadata?.legal.licenseUrl || dapp.licenseUrl)
  const copyrightUrl = metadata?.legal.copyrightUrl || dapp.copyrightUrl || undefined
  const privacyPolicyUrl = normalizeOptionalUrl(metadata?.legal.privacyPolicyUrl || dapp.privacyPolicyUrl)

  return {
    description: shortDescription,
    extensions: {
      i18n: {
        'en-US': {
          '1': longDescription,
          '2': newInVersion,
          '4': releaseName,
          '5': shortDescription.slice(0, 50),
        },
      },
      solana_dapp_store: {
        android_details: {
          android_package: release.androidPackage || dapp.androidPackage,
          cert_fingerprint: release.certificateFingerprint || '',
          locales,
          min_sdk: release.minSdkVersion ?? 1,
          permissions: release.permissions ?? [],
          target_sdk: release.targetSdkVersion ?? null,
          version: release.versionName || '',
          version_code: release.versionCode ?? 0,
        },
        files: [
          {
            mime: bundle.installFile.mimeType || inferMimeType(inferFileNameFromUrl(installUri)),
            purpose: 'install',
            sha256: bundle.installFile.sha256 || release.releaseFileHash || '',
            size: bundle.installFile.size ?? release.releaseFileSize ?? 0,
            uri: installUri,
          },
        ],
        media,
        publisher_details: {
          contact: publisherContact,
          name: publisher.name || '',
          support_email: publisherSupportEmail,
          ...(publisherWebsite ? { website: publisherWebsite } : {}),
        },
        release_details: {
          localized_resources: { long_description: '1', name: '4', new_in_version: '2', short_description: '5' },
          updated_on: new Date().toISOString(),
          ...(licenseUrl ? { license_url: licenseUrl } : {}),
          ...(copyrightUrl ? { copyright_url: copyrightUrl } : {}),
          ...(privacyPolicyUrl ? { privacy_policy_url: privacyPolicyUrl } : {}),
        },
      },
    },
    image: iconMedia.uri,
    name: releaseName,
    properties: { category: 'dApp', creators: [{ address: publisherAddress, share: 100 }] },
    schema_version: NFT_SCHEMA_VERSION,
    ...(publisherWebsite ? { external_url: publisherWebsite } : {}),
    // Recorded for the caller; stripped before the document is uploaded.
    __origin: sourceKind,
  }
}

function firstNonEmpty(candidates: Array<string[] | undefined>): string[] | undefined {
  return candidates.find((candidate) => candidate && candidate.length > 0)
}
