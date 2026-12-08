import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type Address,
  createKeyPairSignerFromPrivateKeyBytes,
  getAddressDecoder,
  getAddressEncoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from '@solana/kit'
import { createApp } from '../src/app.ts'
import { readMp4Dimensions } from '../src/publish/data-access/media-dimensions.ts'
import { PORTAL_API_KEY_ENV, resolvePortalApiKey } from '../src/publish/data-access/portal-api-key.ts'
import { createPortalClient } from '../src/publish/data-access/portal-client.ts'
import {
  callCreateIngestionSessionWithRetry,
  callPortalProcedure,
  finalizeUploadedFile,
} from '../src/publish/data-access/portal-http.ts'
import {
  buildReleaseMetadataDocument,
  type ReleaseMetadataPortalClient,
} from '../src/publish/data-access/portal-release-metadata.ts'
import {
  DEFAULT_LOCAL_PORTAL_URL,
  DEFAULT_PRODUCTION_PORTAL_URL,
  resolvePortalApiBaseUrl,
} from '../src/publish/data-access/portal-targets.ts'
import {
  mapBackendBundleToPublicationBundle,
  translateBackendPublicationSession,
} from '../src/publish/data-access/portal-translators.ts'
import { createAttestationPayload } from '../src/publish/data-access/publication-attestation.ts'
import {
  checkSignerBalance,
  MIN_PUBLICATION_SIGNER_BALANCE_LAMPORTS,
  resolveBalanceCheckRpcUrl,
} from '../src/publish/data-access/publication-funding.ts'
import { loadKeypairSignerFromFile } from '../src/publish/data-access/publication-keypair.ts'
import {
  decodeCreateV1CollectionAddress,
  signSerializedTransaction,
} from '../src/publish/data-access/publication-signer.ts'
import { createPublicationWorkflow } from '../src/publish/data-access/publication-workflow.ts'
import type {
  PortalClient,
  PublicationBundle,
  PublicationEvent,
  PublicationIngestionSession,
  PublicationSession,
  PublishCommandOptions,
  PublishResumeCommandOptions,
} from '../src/publish/data-access/publish-types.ts'
import {
  resolvePublicationSource,
  type RunPublishDependencies,
  runPublish,
} from '../src/publish/publish-feature-publish.ts'
import { type RunPublishResumeDependencies, runPublishResume } from '../src/publish/publish-feature-resume.ts'
import { createPublishProgress, formatBytes } from '../src/publish/ui/publish-ui-progress.ts'
import { formatPublicationSummary, formatResumeHint } from '../src/publish/ui/publish-ui-summary.ts'
// Captured from the 1.x dapp-store CLI, so signing stays byte-identical to what the portal accepts.
import fixtures from './fixtures/publish/signing.json'

const signerSeed = new Uint8Array(32).fill(fixtures.signerSeedByte)
const createSigner = () => createKeyPairSignerFromPrivateKeyBytes(signerSeed)
const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aR3sAAAAASUVORK5CYII=',
  'base64',
)
const twoByThreePng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFElEQVR42mP8z8AARMAgYGJAAwA5WQYB8m8VXwAAAABJRU5ErkJggg==',
  'base64',
)

async function withTempDir(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'publish-test-'))

  try {
    await run(directory)
  } finally {
    await rm(directory, { force: true, recursive: true })
  }
}

function procedureResponse(result: unknown, status = 200): Response {
  return new Response(JSON.stringify({ result: { data: result } }), {
    headers: { 'content-type': 'application/json' },
    status,
  })
}

/** A fetch that answers each call from the queue in order and records every request. */
function queuedFetch(responses: Array<Response | ((url: string, init?: RequestInit) => Response)>) {
  const calls: Array<{ body: string | undefined; init?: RequestInit; url: string }> = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const next = responses.shift()

    if (!next) {
      throw new Error(`Unexpected request to ${url}`)
    }

    calls.push({ body: await readBody(init?.body), init, url })
    return typeof next === 'function' ? next(url, init) : next
  }) as typeof fetch

  return { calls, fetch: fetchImpl }
}

async function readBody(body: RequestInit['body']): Promise<string | undefined> {
  if (body === undefined || body === null) {
    return undefined
  }

  if (typeof body === 'string') {
    return body
  }

  if (body instanceof Uint8Array) {
    return Buffer.from(body).toString()
  }

  if (body instanceof ReadableStream) {
    return Buffer.from(await new Response(body).arrayBuffer()).toString()
  }

  return String(body)
}

/** A bundle the fixture transactions were built for: the fixture signer owns the app and its collection. */
function createBundle(overrides: Partial<PublicationBundle> = {}): PublicationBundle {
  return {
    dapp: {
      androidPackage: 'com.example.app',
      dappIconUrl: 'https://r2.solanamobiledappstore.com/a/icon.png',
      dappName: 'Example App',
      description: 'A longer description',
      id: 'dapp-1',
      subtitle: 'Short',
      walletAddress: fixtures.signerAddress,
    },
    ingestionSessionId: 'ing-1',
    installFile: {
      mimeType: 'application/vnd.android.package-archive',
      size: 10,
      uri: 'https://cdn.example.com/app.apk',
    },
    publicationSessionId: 'pub-1',
    publisher: {
      email: 'team@example.com',
      id: 'publisher-1',
      name: 'Example Publisher',
      type: 'organization',
      website: 'https://example.com',
    },
    release: {
      androidPackage: 'com.example.app',
      id: 'rel-1',
      localizedName: 'Example App',
      newInVersion: 'Bug fixes',
      releaseMetadataUri: 'https://cdn.example.com/release.json',
      versionCode: 3,
      versionName: '1.2.0',
    },
    releaseId: 'rel-1',
    signerAuthority: {
      acceptedSignerRoles: ['publisher'],
      appMintAddress: fixtures.appMintAddress,
      collectionAuthority: fixtures.signerAddress,
      dappId: 'dapp-1',
      dappWalletAddress: fixtures.signerAddress,
      sameSignerRequired: true,
    },
    ...overrides,
  }
}

function createSession(overrides: Partial<PublicationSession> = {}): PublicationSession {
  return {
    created: '2024-01-01T00:00:00.000Z',
    id: 'pub-1',
    ingestionSessionId: 'ing-1',
    metadataUri: 'https://cdn.example.com/release.json',
    releaseId: 'rel-1',
    stage: 'PreparedForMint',
    updated: '2024-01-01T00:00:00.000Z',
    ...overrides,
  }
}

interface FakePortal {
  calls: string[]
  client: PortalClient
  uploads: Array<{ bytes: string; url: string }>
}

/**
 * A portal that walks a publication through every step. `ingestion` lists the states the ingestion
 * session reports on successive polls; the last one carries the bundle and publication session.
 */
function createFakePortal(
  input: {
    bundle?: PublicationBundle
    ingestion?: PublicationIngestionSession[]
    overrides?: Partial<PortalClient>
    session?: PublicationSession
    stagingKey?: string
  } = {},
): FakePortal {
  const bundle = input.bundle ?? createBundle()
  const session = input.session ?? createSession()
  const calls: string[] = []
  const uploads: Array<{ bytes: string; url: string }> = []
  const ingestion = [
    ...(input.ingestion ?? [
      { id: 'ing-1', idempotencyKey: 'k', processingProgress: 40, status: 'processing', whatsNew: 'Bug fixes' },
      {
        androidPackage: 'com.example.app',
        bundle,
        id: 'ing-1',
        idempotencyKey: 'k',
        publicationSession: session,
        publicationSessionId: 'pub-1',
        releaseId: 'rel-1',
        status: 'ready',
        versionName: '1.2.0',
        whatsNew: 'Bug fixes',
      },
    ]),
  ] satisfies PublicationIngestionSession[]
  const record = <T>(name: string, value: T) => {
    calls.push(name)
    return Promise.resolve(value)
  }
  let transactionCount = 0

  const client: PortalClient = {
    cleanupRelease: ({ releaseId }) =>
      record('cleanupRelease', { action: 'deleted', message: 'deleted', releaseId, success: true }),
    createIngestionSession: () =>
      record('createIngestionSession', {
        id: 'ing-1',
        idempotencyKey: 'k',
        publicationSessionId: 'pub-1',
        releaseId: 'rel-1',
        status: 'created',
        whatsNew: 'Bug fixes',
      }),
    createUploadTarget: () =>
      record('createUploadTarget', {
        key: 'k',
        providerId: 'p',
        publicUrl: 'https://cdn.example.com/app.apk',
        uploadUrl: 'https://uploads.example.com/app.apk',
        ...(input.stagingKey ? { stagingKey: input.stagingKey } : {}),
      }),
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      uploads.push({ bytes: (await readBody(init?.body)) ?? '', url: String(url) })
      return new Response('', { status: 200 })
    }) as typeof fetch,
    finalizeUpload: () =>
      record('finalizeUpload', {
        key: 'k',
        providerId: 'p',
        publicUrl: 'https://cdn.example.com/final.apk',
        reused: false,
      }),
    getAttestationBlockData: () =>
      record('getAttestationBlockData', { blockhash: fixtures.attestation.blockhash, slot: fixtures.attestation.slot }),
    getIngestionSession: () => record('getIngestionSession', ingestion.length > 1 ? ingestion.shift()! : ingestion[0]!),
    getPublicationBundle: () => record('getPublicationBundle', bundle),
    getPublicationSession: () => record('getPublicationSession', session),
    markReleaseCollectionAsVerified: ({ releaseId }) =>
      record('markReleaseCollectionAsVerified', { releaseId, success: true }),
    prepareReleaseNftTransaction: () =>
      record('prepareReleaseNftTransaction', {
        blockhash: fixtures.blockhash,
        lastValidBlockHeight: 1,
        metadataUri: 'https://cdn.example.com/release.json',
        mintAddress: fixtures.mintAddress,
        transaction: fixtures.releaseMintPartiallySigned,
      }),
    prepareVerifyCollectionTransaction: () =>
      record('prepareVerifyCollectionTransaction', {
        blockhash: fixtures.blockhash,
        lastValidBlockHeight: 1,
        transaction: fixtures.verifyCollectionUnsigned,
      }),
    saveReleaseNftData: ({ mintAddress, releaseId }) =>
      record('saveReleaseNftData', { mintAddress, releaseId, success: true }),
    submitSignedTransaction: () =>
      record('submitSignedTransaction', { transactionSignature: `sig-${++transactionCount}` }),
    submitToStore: () => record('submitToStore', { hubspotTicketId: 'T-1', message: 'ok', success: true }),
    ...input.overrides,
  }

  return { calls, client, uploads }
}

/** A spinner that records what each phase ended on, in the order it was printed. */
function createFakeSpinner(lines: string[]) {
  return () => {
    let current = ''
    return {
      cancel: (message = current) => lines.push(`cancel ${message}`),
      clear: () => {},
      error: (message = current) => lines.push(`error ${message}`),
      get isCancelled() {
        return false
      },
      message: (message = current) => {
        current = message
      },
      start: (message = '') => {
        current = message
      },
      stop: (message = current) => lines.push(`done ${message}`),
    }
  }
}

function createCapturingDependencies(portal: FakePortal) {
  const lines: string[] = []
  const output = { cancelled: '', lines, notes: [] as string[], outro: '' }
  const dependencies = {
    balanceClientFactory: () => ({ getBalance: async () => BigInt(MIN_PUBLICATION_SIGNER_BALANCE_LAMPORTS) }),
    cancel: (message: string) => {
      output.cancelled = message
    },
    createPortalClient: () => portal.client,
    env: { [PORTAL_API_KEY_ENV]: 'portal-key' },
    formatCommand: (command: string) => `solana-mobile ${command}`,
    intro: () => {},
    loadSigner: () => createSigner(),
    log: (message: string) => lines.push(message),
    note: (message: string) => output.notes.push(message),
    outro: (message: string) => {
      output.outro = message
    },
    progress: {
      interactive: false,
      log: { info: (m: string) => lines.push(m), warn: (m: string) => lines.push(`warn ${m}`) },
      spinner: createFakeSpinner(lines),
    },
    warn: (message: string) => lines.push(`warn ${message}`),
    workflow: { pollIntervalMs: 0, sleep: async () => {} },
  } satisfies RunPublishDependencies & RunPublishResumeDependencies

  return { dependencies, output }
}

describe('resolvePortalApiBaseUrl', () => {
  test('defaults to the production portal', () => {
    expect(resolvePortalApiBaseUrl({ env: {} })).toBe(`${DEFAULT_PRODUCTION_PORTAL_URL}/api`)
  })

  test('defaults to localhost in local-dev mode', () => {
    expect(resolvePortalApiBaseUrl({ env: {}, localDev: true })).toBe(`${DEFAULT_LOCAL_PORTAL_URL}/api`)
  })

  test('derives /api from the flag, keeping a subpath, and from the environment', () => {
    expect(resolvePortalApiBaseUrl({ env: {}, portalUrl: 'https://portal.example.com/publishing/' })).toBe(
      'https://portal.example.com/publishing/api',
    )
    expect(
      resolvePortalApiBaseUrl({ env: { DAPP_STORE_PORTAL_URL: 'https://staging.publish.solanamobile.com' } }),
    ).toBe('https://staging.publish.solanamobile.com/api')
  })

  test('rejects plain HTTP outside local-dev and remote hosts inside it', () => {
    expect(() => resolvePortalApiBaseUrl({ env: {}, portalUrl: 'http://portal.example.com' })).toThrow(
      'Portal endpoints must use HTTPS unless --local-dev is set',
    )
    expect(() => resolvePortalApiBaseUrl({ env: {}, localDev: true, portalUrl: 'https://portal.example.com' })).toThrow(
      'only allows localhost portal endpoints',
    )
    expect(() => resolvePortalApiBaseUrl({ env: {}, portalUrl: 'not a url' })).toThrow('Invalid portal URL')
  })
})

describe('resolvePortalApiKey', () => {
  test('reads the environment variable before prompting', async () => {
    await expect(
      resolvePortalApiKey({}, { env: { DAPP_STORE_API_KEY: ' secret ' }, promptSecret: async () => 'prompted' }),
    ).resolves.toBe('secret')
  })

  test('prompts when the variable is unset', async () => {
    const messages: string[] = []
    await expect(
      resolvePortalApiKey(
        {},
        {
          env: {},
          promptSecret: async ({ message }) => {
            messages.push(message)
            return 'prompted'
          },
        },
      ),
    ).resolves.toBe('prompted')
    expect(messages[0]).toContain(PORTAL_API_KEY_ENV)
  })

  test('reads stdin with --api-key-stdin and rejects a terminal or an empty pipe', async () => {
    await expect(
      resolvePortalApiKey({ apiKeyStdin: true }, { env: {}, readStdin: async () => 'piped\n', stdinIsTty: false }),
    ).resolves.toBe('piped')
    await expect(resolvePortalApiKey({ apiKeyStdin: true }, { env: {}, stdinIsTty: true })).rejects.toThrow(
      'expects the API key on stdin',
    )
    await expect(
      resolvePortalApiKey({ apiKeyStdin: true }, { env: {}, readStdin: async () => ' ', stdinIsTty: false }),
    ).rejects.toThrow('No API key was provided on stdin')
  })
})

describe('callPortalProcedure', () => {
  const config = { apiBaseUrl: 'https://portal.example.com/api', apiKey: 'portal-key' }

  test('sends queries as GET with the input in the query string and the API key header', async () => {
    const { calls, fetch } = queuedFetch([procedureResponse({ ok: true })])

    await expect(
      callPortalProcedure({ ...config, fetch }, 'publication.getIngestionSession', { sessionId: 's' }, 'query'),
    ).resolves.toEqual({ ok: true })
    const url = new URL(calls[0]!.url)
    expect(url.pathname).toBe('/api/trpc/publication.getIngestionSession')
    expect(url.searchParams.get('input')).toBe('{"sessionId":"s"}')
    expect(calls[0]!.init?.method).toBe('GET')
    expect(new Headers(calls[0]!.init?.headers).get('x-api-key')).toBe('portal-key')
  })

  test('sends mutations as JSON POST and unwraps Either envelopes', async () => {
    const { calls, fetch } = queuedFetch([
      procedureResponse({ _tag: 'Right', right: { id: '1' } }),
      procedureResponse({ _tag: 'Left', left: { message: 'nope' } }),
    ])

    await expect(
      callPortalProcedure({ ...config, fetch }, 'publication.cleanupRelease', { releaseId: 'r' }),
    ).resolves.toEqual({ id: '1' })
    expect(calls[0]!.init?.method).toBe('POST')
    expect(calls[0]!.body).toBe('{"releaseId":"r"}')
    await expect(callPortalProcedure({ ...config, fetch }, 'publication.cleanupRelease', {})).rejects.toThrow('nope')
  })

  test('reports the portal error message, the status, and unparsable bodies', async () => {
    const { fetch } = queuedFetch([
      new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), { status: 401 }),
      new Response('', { status: 502 }),
      new Response('<html>Bad Gateway</html>', { status: 200 }),
    ])

    await expect(callPortalProcedure({ ...config, fetch }, 'p', {})).rejects.toThrow('p: Unauthorized')
    await expect(callPortalProcedure({ ...config, fetch }, 'p', {})).rejects.toThrow(
      'p: Portal request failed with status 502',
    )
    await expect(callPortalProcedure({ ...config, fetch }, 'p', {})).rejects.toThrow(
      'Failed to parse portal response from p: <html>Bad Gateway</html>',
    )
  })

  test('retries createIngestionSession on gateway errors only', async () => {
    const slept: number[] = []
    const { fetch } = queuedFetch([
      new Response('<html>Bad Gateway</html>', { status: 200 }),
      procedureResponse({ id: 'ing' }),
    ])

    await expect(
      callCreateIngestionSessionWithRetry({ ...config, fetch }, {}, async (ms) => {
        slept.push(ms)
      }),
    ).resolves.toEqual({ id: 'ing' })
    expect(slept).toEqual([1500])

    const denied = queuedFetch([new Response(JSON.stringify({ error: { message: 'Forbidden' } }), { status: 403 })])
    await expect(callCreateIngestionSessionWithRetry({ ...config, fetch: denied.fetch }, {})).rejects.toThrow(
      'Forbidden',
    )
  })
})

describe('finalizeUploadedFile', () => {
  const input = { contentType: 'application/json', fileExtension: 'json', fileHash: 'h' }

  test('returns the public URL as is when the portal did not stage the upload', async () => {
    const finalize = async () => {
      throw new Error('must not be called')
    }
    await expect(
      finalizeUploadedFile(
        finalize,
        { key: 'k', providerId: 'p', publicUrl: 'https://cdn/x', uploadUrl: 'https://up/x' },
        input,
      ),
    ).resolves.toBe('https://cdn/x')
  })

  test('finalizes a staged upload and prefers the URL the portal answers with', async () => {
    const seen: unknown[] = []
    const finalize = async (request: unknown) => {
      seen.push(request)
      return { publicUrl: 'https://cdn/final' }
    }
    await expect(
      finalizeUploadedFile(
        finalize,
        { key: 'k', providerId: 'p', publicUrl: 'https://cdn/x', stagingKey: '_staging/x', uploadUrl: 'https://up/x' },
        input,
      ),
    ).resolves.toBe('https://cdn/final')
    expect(seen).toEqual([{ ...input, stagingKey: '_staging/x' }])
  })
})

describe('translators', () => {
  test('keeps the localized short-description fallback distinct from the metadata subtitle', () => {
    const description = 'A'.repeat(80)
    const bundle = mapBackendBundleToPublicationBundle(
      {
        dapp: { dappName: 'Example dApp', description, subtitle: 'Portal subtitle' },
        installFile: {},
        publisher: {},
        release: {},
        signerAuthority: {},
      },
      '',
      'portal',
    )

    expect(bundle.metadata?.shortDescription).toBe('Portal subtitle')
    expect(bundle.metadata?.localizedStrings[0]?.shortDescription).toBe(description.slice(0, 50))
  })

  test('preserves the release fields the metadata document needs', () => {
    const bundle = mapBackendBundleToPublicationBundle(
      {
        dapp: {
          dappName: 'Example dApp',
          editorsChoiceGraphicUrl: 'https://example.com/editor.png',
          id: 'dapp-1',
          walletAddress: 'wallet-1',
        },
        installFile: {},
        publisher: {},
        release: {
          androidPackage: 'com.example.app',
          certificateFingerprint: 'fingerprint',
          id: 'release-1',
          locales: ['en-US'],
          permissions: ['android.permission.INTERNET'],
          releaseFileHash: 'apk-hash',
          targetSdkVersion: 35,
          versionCode: 42,
          versionName: '1.0.42',
        },
        signerAuthority: {},
      },
      'https://example.com/metadata.json',
      'portal',
    )

    expect(bundle.dapp.editorsChoiceGraphicUrl).toBe('https://example.com/editor.png')
    expect(bundle.release).toMatchObject({
      certificateFingerprint: 'fingerprint',
      locales: ['en-US'],
      permissions: ['android.permission.INTERNET'],
      releaseFileHash: 'apk-hash',
      releaseMetadataUri: 'https://example.com/metadata.json',
      targetSdkVersion: 35,
    })
    expect(bundle.signerAuthority).toMatchObject({
      collectionAuthority: 'wallet-1',
      dappWalletAddress: 'wallet-1',
      requiredSigner: 'wallet-1',
    })
  })

  test('maps a session stage to its checkpoint and infers one from recorded signatures', () => {
    expect(translateBackendPublicationSession({ id: 's', releaseId: 'r', stage: 'MintSaved' })).toMatchObject({
      checkpoint: 'mint-saved',
      stage: 'MintSaved',
      status: 'running',
    })
    expect(
      translateBackendPublicationSession({ hubspotTicketId: 'T', id: 's', releaseId: 'r', stage: 'Submitted' }),
    ).toMatchObject({
      checkpoint: 'submitted',
      status: 'completed',
    })
    expect(
      translateBackendPublicationSession({ id: 's', lastError: 'boom', releaseId: 'r', stage: 'Failed' }),
    ).toMatchObject({
      checkpoint: 'created',
      error: 'boom',
      status: 'failed',
    })
    expect(
      translateBackendPublicationSession({
        id: 's',
        mintTransactionSignature: 'sig',
        releaseId: 'r',
        stage: 'Unknown',
      }),
    ).toMatchObject({
      checkpoint: 'bundle-ready',
      mintTransactionSignature: 'sig',
      stage: 'PreparedForMint',
    })
  })
})

describe('buildReleaseMetadataDocument', () => {
  const iconUrl = 'https://r2.solanamobiledappstore.com/a/icon.png'
  const previewUrl = 'https://r2.solanamobiledappstore.com/a/preview.png'
  const s3IconUrl = 'https://uploads.s3.amazonaws.com/logos/icon.png'
  const featureUrl = 'https://uploads.s3.amazonaws.com/previews/feature.jpg'
  const remoteFiles: Record<string, { data: string; fileName: string; mimeType: string }> = {
    [featureUrl]: { data: onePixelPng.toString('base64'), fileName: 'feature.jpg', mimeType: 'image/jpeg' },
    [iconUrl]: { data: onePixelPng.toString('base64'), fileName: 'icon.png', mimeType: 'image/png' },
    [previewUrl]: { data: twoByThreePng.toString('base64'), fileName: 'preview.png', mimeType: 'image/png' },
    [s3IconUrl]: { data: onePixelPng.toString('base64'), fileName: 'icon.png', mimeType: 'image/png' },
  }

  function createMetadataClient(uploadTargets: string[] = []) {
    const calls = { fetchRemoteFile: [] as string[], uploads: [] as string[], uploadTargets: [] as unknown[] }
    const client: ReleaseMetadataPortalClient = {
      createUploadTarget: async (input) => {
        calls.uploadTargets.push(input)
        const publicUrl = uploadTargets.shift()
        if (!publicUrl) {
          throw new Error('Unexpected upload target request')
        }
        return {
          key: 'k',
          providerId: 'p',
          publicUrl,
          uploadUrl: `https://upload.example.com/${calls.uploadTargets.length}`,
        }
      },
      fetch: (async (url: string | URL | Request) => {
        calls.uploads.push(String(url))
        return new Response('', { status: 200 })
      }) as typeof fetch,
      fetchRemoteFile: async ({ url }) => {
        calls.fetchRemoteFile.push(url)
        const file = remoteFiles[url]
        if (!file) {
          throw new Error(`Unexpected remote file fetch for ${url}`)
        }
        return file
      },
      finalizeUpload: async () => {
        throw new Error('not staged')
      },
    }

    return { calls, client }
  }

  const metadataBundle = createBundle({
    dapp: {
      ...createBundle().dapp,
      appWebsite: 'https://example.com',
      dappIconUrl: iconUrl,
      dappPreviewUrls: [previewUrl],
      licenseUrl: 'https://example.com/license',
      privacyPolicyUrl: 'example.com/privacy',
    },
    release: {
      ...createBundle().release,
      certificateFingerprint: 'fingerprint',
      minSdkVersion: 26,
      permissions: ['android.permission.INTERNET'],
      targetSdkVersion: 36,
    },
  })

  test('reuses media already on the public bucket and fills the 0.4.0 schema', async () => {
    const { calls, client } = createMetadataClient()
    const document = (await buildReleaseMetadataDocument(client, metadataBundle, 'portal')) as Record<string, any>

    expect(document.schema_version).toBe('0.4.0')
    expect(document.name).toBe('Example App')
    expect(document.image).toBe(iconUrl)
    expect(document.external_url).toBe('https://example.com')
    expect(document.extensions.solana_dapp_store.media).toEqual([
      { height: 1, mime: 'image/png', purpose: 'icon', sha256: expect.any(String), uri: iconUrl, width: 1 },
      { height: 3, mime: 'image/png', purpose: 'screenshot', sha256: expect.any(String), uri: previewUrl, width: 2 },
    ])
    expect(document.extensions.solana_dapp_store.android_details).toEqual({
      android_package: 'com.example.app',
      cert_fingerprint: 'fingerprint',
      locales: ['en-US'],
      min_sdk: 26,
      permissions: ['android.permission.INTERNET'],
      target_sdk: 36,
      version: '1.2.0',
      version_code: 3,
    })
    expect(document.extensions.solana_dapp_store.release_details).toMatchObject({
      license_url: 'https://example.com/license',
      privacy_policy_url: 'https://example.com/privacy',
    })
    expect(document.extensions.solana_dapp_store.files[0]).toEqual({
      mime: 'application/vnd.android.package-archive',
      purpose: 'install',
      sha256: '',
      size: 10,
      uri: 'https://cdn.example.com/app.apk',
    })
    expect(document.properties.creators).toEqual([{ address: fixtures.signerAddress, share: 100 }])
    expect(calls.uploadTargets).toHaveLength(0)
    expect(calls.uploads).toHaveLength(0)
  })

  test('mirrors media hosted elsewhere to the public bucket, keeping its own MIME type', async () => {
    const { calls, client } = createMetadataClient([
      'https://r2.solanamobiledappstore.com/a/r2-icon.png',
      'https://r2.solanamobiledappstore.com/a/r2-feature.jpg',
    ])
    const bundle = createBundle({
      dapp: { ...createBundle().dapp, dappIconUrl: s3IconUrl, featureGraphicUrl: featureUrl },
    })
    const document = (await buildReleaseMetadataDocument(client, bundle, 'portal')) as Record<string, any>

    expect(document.image).toBe('https://r2.solanamobiledappstore.com/a/r2-icon.png')
    expect(document.extensions.solana_dapp_store.media).toMatchObject([
      { mime: 'image/png', purpose: 'icon', uri: 'https://r2.solanamobiledappstore.com/a/r2-icon.png' },
      { mime: 'image/jpeg', purpose: 'featureGraphic', uri: 'https://r2.solanamobiledappstore.com/a/r2-feature.jpg' },
    ])
    expect(calls.uploadTargets).toEqual([
      { contentType: 'image/png', fileExtension: 'png', fileHash: expect.any(String) },
      { contentType: 'image/jpeg', fileExtension: 'jpg', fileHash: expect.any(String) },
    ])
    expect(calls.uploads).toEqual(['https://upload.example.com/1', 'https://upload.example.com/2'])
  })

  test('normalizes schemeless media URLs and fails without an icon', async () => {
    const { calls, client } = createMetadataClient()
    const bundle = createBundle({
      dapp: { ...createBundle().dapp, dappIconUrl: 'r2.solanamobiledappstore.com/a/icon.png' },
    })

    const document = (await buildReleaseMetadataDocument(client, bundle, 'portal')) as Record<string, any>
    expect(document.image).toBe(iconUrl)
    expect(calls.fetchRemoteFile).toEqual([iconUrl])

    await expect(
      buildReleaseMetadataDocument(
        client,
        createBundle({ dapp: { ...createBundle().dapp, dappIconUrl: null } }),
        'portal',
      ),
    ).rejects.toThrow('did not include a public app icon URL')
  })
})

describe('readMp4Dimensions', () => {
  /** An ISO BMFF box: 4-byte big-endian size, 4-byte type, payload. */
  function box(type: string, payload: Uint8Array): Uint8Array {
    const bytes = new Uint8Array(8 + payload.length)
    new DataView(bytes.buffer).setUint32(0, bytes.length)
    bytes.set(new TextEncoder().encode(type), 4)
    bytes.set(payload, 8)
    return bytes
  }

  function trackHeader(version: 0 | 1, width: number, height: number): Uint8Array {
    const payload = new Uint8Array(version === 1 ? 96 : 84)
    const view = new DataView(payload.buffer)
    payload[0] = version
    view.setUint32(payload.length - 8, width * 65536)
    view.setUint32(payload.length - 4, height * 65536)
    return payload
  }

  test('reads the first visual track size from the tkhd box, for both header versions', () => {
    const audioTrack = box('trak', box('tkhd', trackHeader(0, 0, 0)))
    const videoTrack = box('trak', box('tkhd', trackHeader(1, 1080, 1920)))
    const file = new Uint8Array([
      ...box('ftyp', new Uint8Array(4)),
      ...box('moov', new Uint8Array([...audioTrack, ...videoTrack])),
    ])

    expect(readMp4Dimensions(file)).toEqual({ height: 1920, width: 1080 })
    expect(readMp4Dimensions(box('moov', box('trak', box('tkhd', trackHeader(0, 640, 480)))))).toEqual({
      height: 480,
      width: 640,
    })
    expect(readMp4Dimensions(box('moov', box('trak', box('mdia', new Uint8Array(4)))))).toBeUndefined()
    expect(readMp4Dimensions(new Uint8Array([0, 0, 0, 99, 1, 2, 3, 4]))).toBeUndefined()
  })
})

describe('signing', () => {
  const releaseMintValidation = {
    expectedAppMintAddress: fixtures.appMintAddress,
    expectedBlockhash: fixtures.blockhash,
    expectedFeePayerAddress: fixtures.signerAddress,
    expectedMintAddress: fixtures.mintAddress,
    expectedSignerAddress: fixtures.signerAddress,
    kind: 'release-mint' as const,
  }
  const decode = (base64: string) => getTransactionDecoder().decode(Buffer.from(base64, 'base64'))

  test('loads a Solana CLI keypair file and rejects other files', async () => {
    await withTempDir(async (directory) => {
      const keypairPath = join(directory, 'signer.json')
      await writeFile(
        keypairPath,
        JSON.stringify([...signerSeed, ...getAddressEncoder().encode(fixtures.signerAddress as Address)]),
      )
      expect((await loadKeypairSignerFromFile(keypairPath)).address).toBe(fixtures.signerAddress as Address)

      const invalidPath = join(directory, 'invalid.json')
      await writeFile(invalidPath, '[1,2,3]')
      await expect(loadKeypairSignerFromFile(invalidPath)).rejects.toThrow(
        `Unable to load a Solana keypair from ${invalidPath}`,
      )
      await expect(loadKeypairSignerFromFile(join(directory, 'missing.json'))).rejects.toThrow(
        'Unable to load a Solana keypair',
      )
    })
  })

  test('signs the release mint transaction byte-identically to the 1.x CLI, keeping the mint signature', async () => {
    const signed = await signSerializedTransaction(
      await createSigner(),
      fixtures.releaseMintPartiallySigned,
      releaseMintValidation,
    )

    expect(signed).toBe(fixtures.releaseMintSigned)
    const input = decode(fixtures.releaseMintPartiallySigned)
    const output = decode(signed)
    expect(output.messageBytes).toEqual(input.messageBytes)
    expect(output.signatures[fixtures.mintAddress as Address]).toEqual(
      input.signatures[fixtures.mintAddress as Address],
    )
  })

  test('signs the collection verification transaction byte-identically to the 1.x CLI', async () => {
    await expect(
      signSerializedTransaction(await createSigner(), fixtures.verifyCollectionUnsigned, {
        expectedBlockhash: fixtures.blockhash,
        expectedCollectionAuthority: fixtures.signerAddress,
        expectedCollectionMintAddress: fixtures.appMintAddress,
        expectedFeePayerAddress: fixtures.signerAddress,
        expectedNftMintAddress: fixtures.mintAddress,
        expectedSignerAddress: fixtures.signerAddress,
        kind: 'verify-collection',
      }),
    ).resolves.toBe(fixtures.verifyCollectionSigned)
  })

  test('refuses transactions with unexpected programs, tampered bytes, or another collection', async () => {
    const signer = await createSigner()
    await expect(
      signSerializedTransaction(signer, fixtures.releaseMintWithUnexpectedProgram, releaseMintValidation),
    ).rejects.toThrow('unexpected program ids')

    const tampered = Buffer.from(fixtures.releaseMintPartiallySigned, 'base64')
    tampered[tampered.indexOf('release.json')] = 'R'.charCodeAt(0)
    await expect(signSerializedTransaction(signer, tampered.toString('base64'), releaseMintValidation)).rejects.toThrow(
      'invalid existing signatures',
    )

    await expect(
      signSerializedTransaction(signer, fixtures.releaseMintPartiallySigned, {
        ...releaseMintValidation,
        expectedAppMintAddress: fixtures.mintAddress,
      }),
    ).rejects.toThrow('collection mismatch')

    await expect(
      signSerializedTransaction(signer, fixtures.releaseMintPartiallySigned, {
        ...releaseMintValidation,
        expectedSignerAddress: fixtures.appMintAddress,
      }),
    ).rejects.toThrow('Publication signer mismatch')
  })

  test('reads the collection key from a CreateV1 instruction', () => {
    const message = getCompiledTransactionMessageDecoder().decode(
      decode(fixtures.releaseMintPartiallySigned).messageBytes,
    )
    const createData = (message.version === 'legacy' ? message.instructions : [])[1]!.data!

    expect(decodeCreateV1CollectionAddress(createData)).toBe(fixtures.appMintAddress)
    expect(() => decodeCreateV1CollectionAddress(createData.subarray(0, 60))).toThrow(RangeError)
  })

  test('produces the attestation payload the 1.x CLI produced', async () => {
    const result = await createAttestationPayload(
      { blockhash: fixtures.attestation.blockhash, slot: fixtures.attestation.slot },
      await createSigner(),
      () => 0.5,
    )

    expect(result.requestUniqueId).toBe(fixtures.attestation.requestUniqueId)
    expect(result.payload).toBe(fixtures.attestation.payload)
  })
})

describe('checkSignerBalance', () => {
  const signerAddress = getAddressDecoder().decode(new Uint8Array(32).fill(7))

  test('checks mainnet by default, an explicit RPC always, and nothing for a local portal', () => {
    expect(resolveBalanceCheckRpcUrl({})).toBe('https://api.mainnet-beta.solana.com')
    expect(resolveBalanceCheckRpcUrl({ localDev: true })).toBeUndefined()
    expect(resolveBalanceCheckRpcUrl({ localDev: true, rpcUrl: 'https://rpc.example.com' })).toBe(
      'https://rpc.example.com',
    )
  })

  test('fails on a low balance, passes a sufficient one, and only warns when the RPC is down', async () => {
    const withBalance = (lamports: bigint) => () => ({ getBalance: async () => lamports })

    await expect(
      checkSignerBalance({ signerAddress }, withBalance(BigInt(MIN_PUBLICATION_SIGNER_BALANCE_LAMPORTS - 1))),
    ).rejects.toThrow('publishing needs at least')
    await expect(
      checkSignerBalance({ signerAddress }, withBalance(BigInt(MIN_PUBLICATION_SIGNER_BALANCE_LAMPORTS))),
    ).resolves.toEqual({ balanceLamports: BigInt(MIN_PUBLICATION_SIGNER_BALANCE_LAMPORTS) })
    await expect(checkSignerBalance({ localDev: true, signerAddress }, withBalance(0n))).resolves.toEqual({})

    const result = await checkSignerBalance({ signerAddress }, () => ({
      getBalance: async () => {
        throw new Error('RPC timeout')
      },
    }))
    expect(result.warning).toContain('Continuing without a SOL preflight check: RPC timeout')
    await expect(checkSignerBalance({ signerAddress: 'nope' }, withBalance(0n))).rejects.toThrow(
      'Invalid signer public key',
    )
  })
})

describe('createPortalClient', () => {
  const config = { apiBaseUrl: 'https://portal.example.com/api', apiKey: 'portal-key' }

  test('maps an APK URL source to the portal externalUrl shape and translates the answer', async () => {
    const { calls, fetch } = queuedFetch([
      procedureResponse({
        bundle: {
          dapp: { androidPackage: 'com.example.app', dappName: 'Example App', id: 'dapp-1', walletAddress: 'wallet-1' },
          installFile: { size: 10, uri: 'https://downloads.example.com/app.apk' },
          publisher: {
            email: 'team@example.com',
            id: 'publisher-1',
            name: 'Publisher',
            type: 'organization',
            website: 'https://example.com',
          },
          release: {
            androidPackage: 'com.example.app',
            id: 'release-1',
            localizedName: 'Example App',
            newInVersion: 'Fixes',
            versionCode: 42,
            versionName: '42',
          },
          signerAuthority: { collectionAuthority: 'wallet-1', dappWalletAddress: 'wallet-1' },
        },
        id: 'ingestion-1',
        idempotencyKey: 'idem-1',
        publicationSession: {
          created: '2024-01-01T00:00:00.000Z',
          id: 'session-1',
          releaseId: 'release-1',
          stage: 'PreparedForMint',
        },
        publicationSessionId: 'session-1',
        releaseId: 'release-1',
        sourceKind: 'externalUrl',
        status: 'Created',
      }),
    ])

    const session = await createPortalClient({ ...config, fetch }).createIngestionSession({
      idempotencyKey: 'idem-1',
      source: { apkUrl: 'https://downloads.example.com/releases/app-release.apk', kind: 'externalUrl' },
      whatsNew: 'Fixes',
    })

    expect(calls[0]!.url).toContain('/trpc/publication.createIngestionSession')
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      idempotencyKey: 'idem-1',
      source: {
        apkUrl: 'https://downloads.example.com/releases/app-release.apk',
        kind: 'externalUrl',
        releaseFileName: 'app-release.apk',
      },
      whatsNew: 'Fixes',
    })
    expect(session).toMatchObject({
      publicationSessionId: 'session-1',
      releaseId: 'release-1',
      sourceKind: 'externalUrl',
      status: 'created',
    })
    expect(session.bundle?.metadata?.installFile.origin).toBe('external')
    expect(session.publicationSession?.checkpoint).toBe('bundle-ready')
  })

  test('builds and uploads the release metadata when the portal has none for the release', async () => {
    const { calls, fetch } = queuedFetch([
      procedureResponse({
        dapp: {
          androidPackage: 'com.example.app',
          dappIconUrl: 'https://r2.solanamobiledappstore.com/a/icon.png',
          dappName: 'Example App',
          id: 'dapp-1',
          walletAddress: 'wallet-1',
        },
        installFile: {
          mimeType: 'application/vnd.android.package-archive',
          size: 10,
          uri: 'https://cdn.example.com/app.apk',
        },
        publisher: {
          email: 'team@example.com',
          id: 'publisher-1',
          name: 'Publisher',
          type: 'organization',
          website: 'https://example.com',
        },
        release: {
          androidPackage: 'com.example.app',
          id: 'release-1',
          localizedName: 'Example App',
          newInVersion: 'Fixes',
          versionCode: 1,
          versionName: '1.0',
        },
        releaseId: 'release-1',
        signerAuthority: { appMintAddress: 'app-mint', collectionAuthority: 'wallet-1', dappWalletAddress: 'wallet-1' },
      }),
      procedureResponse({ data: onePixelPng.toString('base64'), fileName: 'icon.png', mimeType: 'image/png' }),
      procedureResponse({
        key: 'k',
        providerId: 'p',
        publicUrl: 'https://cdn.example.com/release.json',
        stagingKey: '_staging/1',
        uploadUrl: 'https://uploads.example.com/release.json',
      }),
      new Response('', { status: 200 }),
      procedureResponse({
        key: 'k',
        providerId: 'p',
        publicUrl: 'https://cdn.example.com/final/release.json',
        reused: false,
      }),
    ])

    const bundle = await createPortalClient({ ...config, fetch }).getPublicationBundle({ releaseId: 'release-1' })

    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual([
      '/api/trpc/publication.getPublicationBundle',
      '/api/trpc/fetchRemoteFile',
      '/api/trpc/publication.createUploadTarget',
      '/release.json',
      '/api/trpc/publication.finalizeUpload',
    ])
    const uploaded = JSON.parse(calls[3]!.body!)
    expect(uploaded.__origin).toBeUndefined()
    expect(uploaded.schema_version).toBe('0.4.0')
    expect(uploaded.extensions.solana_dapp_store.android_details.android_package).toBe('com.example.app')
    expect(bundle.release.releaseMetadataUri).toBe('https://cdn.example.com/final/release.json')
    expect(bundle.releaseId).toBe('release-1')
  })

  test('reuses the portal metadata URI and sends the remembered session id with signed transactions', async () => {
    const { calls, fetch } = queuedFetch([
      procedureResponse({
        created: '2024-01-01T00:00:00.000Z',
        id: 'session-9',
        releaseId: 'release-9',
        stage: 'MintSubmitted',
      }),
      procedureResponse({
        dapp: { dappName: 'Example App', id: 'dapp-1' },
        installFile: {},
        publisher: {},
        release: { id: 'release-9', nftMetadataUri: 'https://cdn.example.com/existing.json' },
        signerAuthority: {},
      }),
      procedureResponse({
        created: '2024-01-01T00:00:00.000Z',
        id: 'session-9',
        releaseId: 'release-9',
        stage: 'MintSubmitted',
      }),
      procedureResponse({ transactionSignature: 'sig' }),
    ])
    const client = createPortalClient({ ...config, fetch })

    await client.getPublicationSession({ releaseId: 'release-9' })
    const bundle = await client.getPublicationBundle({ releaseId: 'release-9' })
    await client.submitSignedTransaction({ signedTransaction: 'tx' })

    expect(bundle.release.releaseMetadataUri).toBe('https://cdn.example.com/existing.json')
    expect(bundle.publicationSessionId).toBe('session-9')
    expect(JSON.parse(calls[3]!.body!)).toEqual({ publicationSessionId: 'session-9', signedTransaction: 'tx' })
  })
})

describe('createPublicationWorkflow', () => {
  function collectEvents() {
    const events: Array<{ event: PublicationEvent; level: string; message: string }> = []
    const logger = {
      debug: (message: string, event: PublicationEvent) => events.push({ event, level: 'debug', message }),
      info: (message: string, event: PublicationEvent) => events.push({ event, level: 'info', message }),
      warn: (message: string, event: PublicationEvent) => events.push({ event, level: 'warn', message }),
    }

    return { events, logger }
  }

  test('uploads a local APK, waits for the portal, then mints, verifies, attests and submits', async () => {
    await withTempDir(async (directory) => {
      const apkPath = join(directory, 'app-release.apk')
      await writeFile(apkPath, 'apk-binary')
      const portal = createFakePortal({ stagingKey: '_staging/1' })
      const { events, logger } = collectEvents()

      const result = await createPublicationWorkflow(portal.client, {
        logger,
        pollIntervalMs: 0,
        sleep: async () => {},
      }).startPublication({
        idempotencyKey: 'idem',
        signer: await createSigner(),
        source: { fileName: 'app-release.apk', filePath: apkPath, kind: 'apk-file' },
        whatsNew: 'Bug fixes',
      })

      expect(portal.uploads).toEqual([{ bytes: 'apk-binary', url: 'https://uploads.example.com/app.apk' }])
      expect(portal.calls).toEqual([
        'createUploadTarget',
        'finalizeUpload',
        'createIngestionSession',
        'getIngestionSession',
        'getIngestionSession',
        'prepareReleaseNftTransaction',
        'submitSignedTransaction',
        'saveReleaseNftData',
        'prepareVerifyCollectionTransaction',
        'submitSignedTransaction',
        'markReleaseCollectionAsVerified',
        'getAttestationBlockData',
        'submitToStore',
      ])
      expect(result).toMatchObject({
        collectionMintAddress: fixtures.appMintAddress,
        collectionTransactionSignature: 'sig-2',
        hubspotTicketId: 'T-1',
        ingestionSessionId: 'ing-1',
        publicationSessionId: 'pub-1',
        releaseId: 'rel-1',
        releaseMintAddress: fixtures.mintAddress,
        releaseTransactionSignature: 'sig-1',
      })

      const completed = events.filter(({ event }) => event.status === 'complete').map(({ event }) => event.step)
      expect(completed).toEqual([
        'source.upload',
        'ingestion.create',
        'ingestion.wait',
        'bundle.load',
        'session.load',
        'mint.submit',
        'mint.save',
        'verify.submit',
        'attestation.create',
        'submit.store',
      ])
      const upload = events.find(({ event, level }) => level === 'debug' && event.step === 'source.upload')
      expect(upload?.event).toMatchObject({ bytesTotal: 10, bytesUploaded: 10, fileName: 'app-release.apk' })
      const processing = events.find(({ event }) => event.step === 'ingestion.wait' && event.ingestionProgress === 40)
      expect(processing?.message).toBe('Portal is processing the APK')
    })
  })

  test('hands an APK URL to the portal without uploading anything', async () => {
    const portal = createFakePortal()
    const { events, logger } = collectEvents()

    await createPublicationWorkflow(portal.client, { logger, sleep: async () => {} }).startPublication({
      signer: await createSigner(),
      source: { kind: 'apk-url', url: 'https://downloads.example.com/releases/app.apk' },
      whatsNew: 'Bug fixes',
    })

    expect(portal.uploads).toEqual([])
    expect(portal.calls.slice(0, 2)).toEqual(['createIngestionSession', 'getIngestionSession'])
    expect(events[0]).toMatchObject({ event: { fileName: 'app.apk', status: 'complete', step: 'source.ready' } })
  })

  test('resumes from the last checkpoint and skips the steps the portal already recorded', async () => {
    const portal = createFakePortal({
      session: createSession({
        mintTransactionSignature: 'sig-old',
        releaseMintAddress: fixtures.mintAddress,
        stage: 'MintSaved',
      }),
    })

    const result = await createPublicationWorkflow(portal.client, { sleep: async () => {} }).resumePublication({
      releaseId: 'rel-1',
      signer: await createSigner(),
    })

    expect(portal.calls).toEqual([
      'getPublicationSession',
      'getPublicationBundle',
      'prepareVerifyCollectionTransaction',
      'submitSignedTransaction',
      'markReleaseCollectionAsVerified',
      'getAttestationBlockData',
      'submitToStore',
    ])
    expect(result).toMatchObject({
      hubspotTicketId: 'T-1',
      releaseMintAddress: fixtures.mintAddress,
      releaseTransactionSignature: 'sig-old',
    })
    await expect(
      createPublicationWorkflow(portal.client).resumePublication({ signer: await createSigner() }),
    ).rejects.toThrow('publication session id or release id is required')
  })

  test('refuses to sign with a keypair that is not the app owner', async () => {
    const portal = createFakePortal({
      bundle: createBundle({
        signerAuthority: { ...createBundle().signerAuthority, dappWalletAddress: fixtures.appMintAddress },
      }),
    })

    await expect(
      createPublicationWorkflow(portal.client).resumePublication({ releaseId: 'rel-1', signer: await createSigner() }),
    ).rejects.toThrow(
      `Publication signer mismatch. Expected ${fixtures.appMintAddress}; received ${fixtures.signerAddress}`,
    )
    expect(portal.calls).toEqual(['getPublicationSession', 'getPublicationBundle'])
  })

  test('rolls back the release when a step fails after the portal created it', async () => {
    const portal = createFakePortal({
      overrides: {
        prepareReleaseNftTransaction: async () => {
          throw new Error('portal exploded')
        },
      },
    })
    const { events, logger } = collectEvents()

    await expect(
      createPublicationWorkflow(portal.client, { logger, sleep: async () => {} }).startPublication({
        signer: await createSigner(),
        source: { kind: 'apk-url', url: 'https://downloads.example.com/app.apk' },
        whatsNew: 'Bug fixes',
      }),
    ).rejects.toThrow('portal exploded')

    expect(portal.calls.at(-1)).toBe('cleanupRelease')
    expect(events.find(({ level }) => level === 'warn')).toMatchObject({
      event: { error: 'portal exploded', releaseId: 'rel-1', step: 'cleanup.release' },
    })
    expect(events.at(-1)).toMatchObject({ message: 'Failed release cleaned up' })
  })

  test('recovers the final state when the portal kept an already submitted release', async () => {
    let attempts = 0
    const portal = createFakePortal({
      overrides: {
        cleanupRelease: async ({ releaseId }) => ({
          action: 'preservedSubmitted',
          message: 'kept',
          releaseId,
          success: true,
        }),
        submitToStore: async () => {
          if (attempts++ === 0) {
            throw new Error('connection reset')
          }
          return { hubspotTicketId: 'T-2', message: 'ok', success: true }
        },
      },
      session: createSession({ releaseMintAddress: fixtures.mintAddress, stage: 'Attested' }),
    })

    const result = await createPublicationWorkflow(portal.client, { sleep: async () => {} }).startPublication({
      signer: await createSigner(),
      source: { kind: 'apk-url', url: 'https://downloads.example.com/app.apk' },
      whatsNew: 'Bug fixes',
    })

    expect(result.hubspotTicketId).toBe('T-2')
    expect(attempts).toBe(2)
    expect(portal.calls.slice(-3)).toEqual(['getPublicationSession', 'getPublicationBundle', 'getAttestationBlockData'])
  })

  test('fails when ingestion fails or never becomes ready', async () => {
    const failed = createFakePortal({
      ingestion: [{ id: 'ing-1', idempotencyKey: 'k', processingError: 'Not an APK', status: 'failed', whatsNew: 'x' }],
    })
    await expect(
      createPublicationWorkflow(failed.client, { sleep: async () => {} }).startPublication({
        signer: await createSigner(),
        source: { kind: 'apk-url', url: 'https://downloads.example.com/app.apk' },
        whatsNew: 'Bug fixes',
      }),
    ).rejects.toThrow('Not an APK')

    const stuck = createFakePortal({
      ingestion: [{ id: 'ing-1', idempotencyKey: 'k', status: 'queued', whatsNew: 'x' }],
    })
    await expect(
      createPublicationWorkflow(stuck.client, { maxPollAttempts: 2, sleep: async () => {} }).startPublication({
        signer: await createSigner(),
        source: { kind: 'apk-url', url: 'https://downloads.example.com/app.apk' },
        whatsNew: 'Bug fixes',
      }),
    ).rejects.toThrow('Timed out waiting for ingestion session ing-1')
  })
})

describe('createPublishProgress', () => {
  test('prints one line per phase and keeps the identifiers the portal handed out', () => {
    const lines: string[] = []
    const progress = createPublishProgress({
      interactive: false,
      log: { info: (m) => lines.push(`info ${m}`), warn: (m) => lines.push(`warn ${m}`) },
      spinner: createFakeSpinner(lines),
      verbose: true,
    })

    progress.logger.info?.('Uploading APK to the portal', {
      bytesTotal: 2048,
      bytesUploaded: 0,
      status: 'running',
      step: 'source.upload',
    })
    progress.logger.info?.('APK uploaded to the portal', {
      bytesTotal: 2048,
      status: 'complete',
      step: 'source.upload',
    })
    progress.logger.info?.('Creating the ingestion session', { status: 'running', step: 'ingestion.create' })
    progress.logger.info?.('Ingestion session created', {
      ingestionSessionId: 'ing-1',
      releaseId: 'rel-1',
      status: 'complete',
      step: 'ingestion.create',
    })
    progress.logger.info?.('Portal processed the APK', {
      androidPackage: 'com.example.app',
      releaseId: 'rel-1',
      status: 'complete',
      step: 'ingestion.wait',
      versionName: '1.2.0',
    })
    progress.logger.warn?.('Rolling back the failed release', {
      releaseId: 'rel-1',
      status: 'running',
      step: 'cleanup.release',
    })

    expect(lines).toEqual([
      'done APK uploaded to the portal (2.00 KB)',
      'info Release ID: rel-1',
      'info Ingestion session ID: ing-1',
      'done Portal processed the APK: com.example.app 1.2.0',
      'warn Rolling back the failed release',
    ])
    expect(progress.fail('boom')).toEqual({ ingestionSessionId: 'ing-1', releaseId: 'rel-1' })
    expect(lines.at(-1)).toBe('error boom')
  })

  test('formats byte counts', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.50 KB')
    expect(formatBytes(25 * 1024 * 1024)).toBe('25.0 MB')
    expect(formatBytes(150 * 1024 * 1024)).toBe('150 MB')
  })

  test('formats the summary and the resume hint', () => {
    const format = (command: string) => `npx solana-mobile@latest ${command}`
    expect(formatResumeHint({ releaseId: 'rel-1' }, format)).toBe(
      'Resume with: npx solana-mobile@latest publish resume --release-id rel-1 --keypair <path>',
    )
    expect(formatResumeHint({ publicationSessionId: 'pub-1' }, format)).toContain('--session-id pub-1')
    expect(formatResumeHint({}, format)).toBeUndefined()
    expect(
      formatPublicationSummary({
        collectionMintAddress: 'coll',
        hubspotTicketId: 'T-1',
        ingestionSessionId: 'ing-1',
        publicationBundle: createBundle(),
        publicationSession: createSession(),
        publicationSessionId: 'pub-1',
        releaseId: 'rel-1',
        releaseMintAddress: 'mint',
      }),
    ).toBe(
      'com.example.app 1.2.0 is now in review.\nRelease mint address: mint\nCollection mint address: coll\nTicket ID: T-1',
    )
  })
})

describe('resolvePublicationSource', () => {
  test('accepts an existing file or an HTTPS URL and rejects anything else', async () => {
    await expect(resolvePublicationSource('./app.apk', async () => true)).resolves.toMatchObject({
      fileName: 'app.apk',
      kind: 'apk-file',
    })
    await expect(resolvePublicationSource('https://example.com/dl/app.apk', async () => false)).resolves.toEqual({
      kind: 'apk-url',
      url: 'https://example.com/dl/app.apk',
    })
    await expect(resolvePublicationSource('./missing.apk', async () => false)).rejects.toThrow('APK file not found')
    await expect(resolvePublicationSource('http://example.com/app.apk', async () => false)).rejects.toThrow(
      'must use HTTPS',
    )
    await expect(resolvePublicationSource(undefined, async () => false)).rejects.toThrow('An APK is required')
  })
})

describe('runPublish', () => {
  test('publishes an APK URL end to end and prints the summary', async () => {
    const portal = createFakePortal()
    const { dependencies, output } = createCapturingDependencies(portal)

    const exitCode = await runPublish(
      { apk: 'https://downloads.example.com/app.apk', keypair: 'signer.json', whatsNew: 'Bug fixes' },
      dependencies,
    )

    expect(output.cancelled).toBe('')
    expect(exitCode).toBe(0)
    expect(output.lines[0]).toBe(
      `Publishing https://downloads.example.com/app.apk with signer ${fixtures.signerAddress}`,
    )
    expect(output.lines.slice(1)).toEqual([
      'done Using the APK URL as the release source',
      'done Portal processed the APK: com.example.app 1.2.0',
      'done Publication session loaded',
      `done Release NFT minted: ${fixtures.mintAddress}`,
      'done Release added to the app collection',
      'done Attestation created',
      'done Release submitted for review (ticket T-1)',
    ])
    expect(output.notes[0]).toContain('com.example.app 1.2.0 is now in review.')
    expect(output.notes[0]).toContain(`Release mint address: ${fixtures.mintAddress}`)
    expect(output.outro).toBe('Done')
  })

  test('validates its inputs before touching the portal', async () => {
    const portal = createFakePortal()
    const { dependencies, output } = createCapturingDependencies(portal)
    const base = { apk: 'https://downloads.example.com/app.apk', keypair: 'signer.json', whatsNew: 'Bug fixes' }

    expect(await runPublish({ ...base, whatsNew: ' ' }, dependencies)).toBe(1)
    expect(output.cancelled).toBe('--whats-new is required: describe what changed in this release.')
    expect(await runPublish({ ...base, keypair: undefined }, dependencies)).toBe(1)
    expect(output.cancelled).toContain('--keypair is required')
    expect(await runPublish({ ...base, apk: undefined }, dependencies)).toBe(1)
    expect(output.cancelled).toContain('An APK is required')
    expect(await runPublish({ ...base, portalUrl: 'http://portal.example.com' }, dependencies)).toBe(1)
    expect(output.cancelled).toContain('must use HTTPS')
    expect(portal.calls).toEqual([])
  })

  test('stops when the API key prompt is cancelled and when the balance is too low', async () => {
    const portal = createFakePortal()
    const { dependencies, output } = createCapturingDependencies(portal)
    const options: PublishCommandOptions = {
      apk: 'https://downloads.example.com/app.apk',
      keypair: 'signer.json',
      whatsNew: 'Bug fixes',
    }

    expect(await runPublish(options, { ...dependencies, env: {}, promptSecret: async () => Symbol('cancel') })).toBe(1)
    expect(output.cancelled).toBe('Cancelled')

    expect(
      await runPublish(options, { ...dependencies, balanceClientFactory: () => ({ getBalance: async () => 0n }) }),
    ).toBe(1)
    expect(output.cancelled).toContain('publishing needs at least')
    expect(portal.calls).toEqual([])
  })

  test('warns but continues when the balance RPC is unreachable', async () => {
    const portal = createFakePortal()
    const { dependencies, output } = createCapturingDependencies(portal)

    const exitCode = await runPublish(
      { apk: 'https://downloads.example.com/app.apk', keypair: 'signer.json', whatsNew: 'Bug fixes' },
      {
        ...dependencies,
        balanceClientFactory: () => ({
          getBalance: async () => {
            throw new Error('RPC down')
          },
        }),
      },
    )

    expect(exitCode).toBe(0)
    expect(output.lines[0]).toContain('warn Unable to confirm the signer balance')
  })

  test('prints the identifiers and the resume command when a later step fails', async () => {
    const portal = createFakePortal({
      overrides: {
        submitToStore: async () => {
          throw new Error('portal exploded')
        },
      },
    })
    const { dependencies, output } = createCapturingDependencies(portal)

    const exitCode = await runPublish(
      { apk: 'https://downloads.example.com/app.apk', keypair: 'signer.json', whatsNew: 'Bug fixes' },
      dependencies,
    )

    expect(exitCode).toBe(1)
    expect(output.lines.slice(-3)).toEqual([
      'error portal exploded',
      'warn Rolling back the failed release',
      'done Failed release cleaned up',
    ])
    expect(output.cancelled).toBe(
      'portal exploded\nResume with: solana-mobile publish resume --release-id rel-1 --keypair <path>',
    )
  })
})

describe('runPublishResume', () => {
  test('resumes by release id and prints the summary', async () => {
    const portal = createFakePortal({
      session: createSession({ releaseMintAddress: fixtures.mintAddress, stage: 'Verified' }),
    })
    const { dependencies, output } = createCapturingDependencies(portal)

    const exitCode = await runPublishResume({ keypair: 'signer.json', releaseId: 'rel-1' }, dependencies)

    expect(output.cancelled).toBe('')
    expect(exitCode).toBe(0)
    expect(output.lines[0]).toBe(`Resuming release rel-1 with signer ${fixtures.signerAddress}`)
    expect(output.lines.slice(1)).toEqual([
      'done Existing publication session loaded',
      'done Publication bundle loaded',
      'done Attestation created',
      'done Release submitted for review (ticket T-1)',
    ])
    expect(portal.calls).toEqual([
      'getPublicationSession',
      'getPublicationBundle',
      'getAttestationBlockData',
      'submitToStore',
    ])
  })

  test('requires exactly one of --release-id and --session-id, and a keypair', async () => {
    const portal = createFakePortal()
    const { dependencies, output } = createCapturingDependencies(portal)

    expect(await runPublishResume({ keypair: 'signer.json' }, dependencies)).toBe(1)
    expect(output.cancelled).toBe('Pass exactly one of --release-id or --session-id.')
    expect(await runPublishResume({ keypair: 'signer.json', releaseId: 'r', sessionId: 's' }, dependencies)).toBe(1)
    expect(output.cancelled).toBe('Pass exactly one of --release-id or --session-id.')
    expect(await runPublishResume({ sessionId: 's' }, dependencies)).toBe(1)
    expect(output.cancelled).toContain('--keypair is required')
    expect(portal.calls).toEqual([])
  })
})

describe('publish command', () => {
  test('passes the APK argument and flags to runPublish', async () => {
    const captured: PublishCommandOptions[] = []
    const app = createApp({
      checkForNewerVersion: async () => undefined,
      runPublish: async (options) => {
        captured.push(options)
        return 0
      },
    })

    await app.parseAsync([
      'node',
      'solana-mobile',
      'publish',
      './app.apk',
      '--whats-new',
      'Bug fixes',
      '--keypair',
      'signer.json',
      '--api-key-stdin',
      '--portal-url',
      'https://staging.publish.solanamobile.com',
      '--verbose',
    ])

    expect(captured).toEqual([
      {
        apiKeyStdin: true,
        apk: './app.apk',
        keypair: 'signer.json',
        portalUrl: 'https://staging.publish.solanamobile.com',
        verbose: true,
        whatsNew: 'Bug fixes',
      },
    ])
  })

  test('routes publish resume to runPublishResume', async () => {
    const captured: PublishResumeCommandOptions[] = []
    const app = createApp({
      checkForNewerVersion: async () => undefined,
      runPublish: async () => {
        throw new Error('runPublish must not run')
      },
      runPublishResume: async (options) => {
        captured.push(options)
        return 0
      },
    })

    await app.parseAsync([
      'node',
      'solana-mobile',
      'publish',
      'resume',
      '--release-id',
      'rel-1',
      '--keypair',
      'signer.json',
      '--local-dev',
    ])

    expect(captured).toEqual([{ keypair: 'signer.json', localDev: true, releaseId: 'rel-1' }])
  })
})
