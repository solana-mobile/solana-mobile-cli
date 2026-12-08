import { access } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { cancel, isCancel, log as clackLog, intro, note, outro } from '@clack/prompts'
import { formatCliCommand } from '../core/util/format-cli-command.ts'
import {
  PORTAL_API_KEY_ENV,
  type ResolvePortalApiKeyDependencies,
  resolvePortalApiKey,
} from './data-access/portal-api-key.ts'
import { createPortalClient } from './data-access/portal-client.ts'
import { resolvePortalApiBaseUrl } from './data-access/portal-targets.ts'
import { type BalanceClientFactory, checkSignerBalance } from './data-access/publication-funding.ts'
import { loadKeypairSignerFromFile } from './data-access/publication-keypair.ts'
import { createPublicationWorkflow, type PublicationWorkflowOptions } from './data-access/publication-workflow.ts'
import type {
  PublicationSigner,
  PublicationSource,
  PublicationWorkflowResult,
  PublishCommandOptions,
} from './data-access/publish-types.ts'
import { createPublishProgress, type PublishProgressDependencies } from './ui/publish-ui-progress.ts'
import { formatPublicationSummary, formatResumeHint } from './ui/publish-ui-summary.ts'

export interface RunPublishDependencies extends ResolvePortalApiKeyDependencies {
  balanceClientFactory?: BalanceClientFactory
  cancel?: (message: string) => void
  createPortalClient?: typeof createPortalClient
  formatCommand?: typeof formatCliCommand
  intro?: (message: string) => void
  loadSigner?: (path: string) => Promise<PublicationSigner>
  log?: (message: string) => void
  note?: (message: string, title?: string) => void
  outro?: (message: string) => void
  pathExists?: (path: string) => Promise<boolean>
  progress?: PublishProgressDependencies
  warn?: (message: string) => void
  workflow?: Pick<PublicationWorkflowOptions, 'maxPollAttempts' | 'pollIntervalMs' | 'sleep'>
}

/**
 * Publishes an APK as a new release of an app that already exists in the dApp Store publisher portal:
 * the APK is uploaded (or its HTTPS URL handed over), the portal reads the package and matches it to the
 * app, and the release NFT is minted, verified and submitted for review with the publisher keypair.
 * Resolves the exit code.
 */
export async function runPublish(
  options: PublishCommandOptions,
  dependencies: RunPublishDependencies = {},
): Promise<number> {
  const {
    balanceClientFactory,
    cancel: showCancel = cancel,
    createPortalClient: createClient = createPortalClient,
    env = process.env,
    formatCommand = formatCliCommand,
    intro: showIntro = intro,
    loadSigner = loadKeypairSignerFromFile,
    log = clackLog.message,
    note: showNote = note,
    outro: showOutro = outro,
    pathExists = exists,
    progress: progressDependencies,
    warn = clackLog.warn,
    workflow: workflowOptions,
    ...apiKeyDependencies
  } = dependencies

  showIntro('solana-mobile publish')

  try {
    const source = await resolvePublicationSource(options.apk, pathExists)
    const whatsNew = options.whatsNew?.trim()
    if (!whatsNew) {
      throw new Error('--whats-new is required: describe what changed in this release.')
    }

    const keypairPath = options.keypair?.trim()
    if (!keypairPath) {
      throw new Error('--keypair is required: the Solana keypair of the wallet that owns the app in the portal.')
    }

    const apiBaseUrl = resolvePortalApiBaseUrl({ env, localDev: options.localDev, portalUrl: options.portalUrl })
    const apiKey = await resolvePortalApiKey(options, { env, ...apiKeyDependencies })
    if (isCancel(apiKey) || typeof apiKey === 'symbol') {
      showCancel('Cancelled')
      return 1
    }

    const signer = await loadSigner(resolve(keypairPath))
    const balance = await checkSignerBalance(
      { localDev: options.localDev, rpcUrl: options.rpcUrl, signerAddress: signer.address },
      balanceClientFactory,
    )
    if (balance.warning) {
      warn(balance.warning)
    }

    const client = createClient({ apiBaseUrl, apiKey })
    log(
      source.kind === 'apk-file'
        ? `Publishing ${source.fileName} with signer ${signer.address}`
        : `Publishing ${source.url} with signer ${signer.address}`,
    )

    const result = await runWorkflowWithProgress(
      { ...progressDependencies, verbose: options.verbose ?? progressDependencies?.verbose },
      formatCommand,
      (logger) =>
        createPublicationWorkflow(client, { ...workflowOptions, logger }).startPublication({
          idempotencyKey: options.idempotencyKey?.trim() || undefined,
          signer,
          source,
          whatsNew,
        }),
    )

    showNote(formatPublicationSummary(result), 'Release submitted')
    showOutro('Done')
    return 0
  } catch (error) {
    showCancel(error instanceof Error ? error.message : String(error))
    return 1
  }
}

/**
 * Runs `run` with the phase spinners attached. On failure, the identifiers the portal handed out are
 * printed together with the resume command, so a half-finished publication can be picked up again.
 */
export async function runWorkflowWithProgress(
  progressDependencies: PublishProgressDependencies,
  formatCommand: typeof formatCliCommand,
  run: (logger: ReturnType<typeof createPublishProgress>['logger']) => Promise<PublicationWorkflowResult>,
): Promise<PublicationWorkflowResult> {
  const progress = createPublishProgress(progressDependencies)

  try {
    const result = await run(progress.logger)
    progress.finish()
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const identifiers = progress.fail(message)
    const hint = formatResumeHint(identifiers, formatCommand)
    throw new Error(hint ? `${message}\n${hint}` : message)
  }
}

/** The `<apk>` argument is a local file, or an HTTPS URL the portal downloads itself. */
export async function resolvePublicationSource(
  apk: string | undefined,
  pathExists: (path: string) => Promise<boolean>,
): Promise<PublicationSource> {
  const value = apk?.trim()
  if (!value) {
    throw new Error('An APK is required: pass a local .apk path or an HTTPS URL.')
  }

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    let url: URL
    try {
      url = new URL(value)
    } catch {
      throw new Error(`Invalid APK URL: ${value}`)
    }

    if (url.protocol !== 'https:') {
      throw new Error(`The APK URL must use HTTPS: ${value}`)
    }

    return { kind: 'apk-url', url: url.toString() }
  }

  const filePath = resolve(value)
  if (!(await pathExists(filePath))) {
    throw new Error(`APK file not found: ${filePath}`)
  }

  return { fileName: basename(filePath), filePath, kind: 'apk-file' }
}

export { PORTAL_API_KEY_ENV }

async function exists(path: string) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
