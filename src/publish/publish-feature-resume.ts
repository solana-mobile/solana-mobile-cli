import { resolve } from 'node:path'
import { cancel, isCancel, log as clackLog, intro, note, outro } from '@clack/prompts'
import { formatCliCommand } from '../core/util/format-cli-command.ts'
import { type ResolvePortalApiKeyDependencies, resolvePortalApiKey } from './data-access/portal-api-key.ts'
import { createPortalClient } from './data-access/portal-client.ts'
import { resolvePortalApiBaseUrl } from './data-access/portal-targets.ts'
import { loadKeypairSignerFromFile } from './data-access/publication-keypair.ts'
import { createPublicationWorkflow } from './data-access/publication-workflow.ts'
import type { PublicationSigner, PublishResumeCommandOptions } from './data-access/publish-types.ts'
import { runWorkflowWithProgress } from './publish-feature-publish.ts'
import type { PublishProgressDependencies } from './ui/publish-ui-progress.ts'
import { formatPublicationSummary } from './ui/publish-ui-summary.ts'

export interface RunPublishResumeDependencies extends ResolvePortalApiKeyDependencies {
  cancel?: (message: string) => void
  createPortalClient?: typeof createPortalClient
  formatCommand?: typeof formatCliCommand
  intro?: (message: string) => void
  loadSigner?: (path: string) => Promise<PublicationSigner>
  log?: (message: string) => void
  note?: (message: string, title?: string) => void
  outro?: (message: string) => void
  progress?: PublishProgressDependencies
}

/**
 * Resumes a publication that stopped after the portal created its release: the portal reports which
 * steps already happened, and only the remaining ones run. Resolves the exit code.
 */
export async function runPublishResume(
  options: PublishResumeCommandOptions,
  dependencies: RunPublishResumeDependencies = {},
): Promise<number> {
  const {
    cancel: showCancel = cancel,
    createPortalClient: createClient = createPortalClient,
    env = process.env,
    formatCommand = formatCliCommand,
    intro: showIntro = intro,
    loadSigner = loadKeypairSignerFromFile,
    log = clackLog.message,
    note: showNote = note,
    outro: showOutro = outro,
    progress: progressDependencies,
    ...apiKeyDependencies
  } = dependencies

  showIntro('solana-mobile publish resume')

  try {
    const releaseId = options.releaseId?.trim()
    const publicationSessionId = options.sessionId?.trim()
    if ((releaseId ? 1 : 0) + (publicationSessionId ? 1 : 0) !== 1) {
      throw new Error('Pass exactly one of --release-id or --session-id.')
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
    const client = createClient({ apiBaseUrl, apiKey })
    log(
      `Resuming ${releaseId ? `release ${releaseId}` : `publication session ${publicationSessionId}`} with signer ${signer.address}`,
    )

    const result = await runWorkflowWithProgress(
      { ...progressDependencies, verbose: options.verbose ?? progressDependencies?.verbose },
      formatCommand,
      (logger) =>
        createPublicationWorkflow(client, { logger }).resumePublication({ publicationSessionId, releaseId, signer }),
    )

    showNote(formatPublicationSummary(result), 'Release submitted')
    showOutro('Done')
    return 0
  } catch (error) {
    showCancel(error instanceof Error ? error.message : String(error))
    return 1
  }
}
