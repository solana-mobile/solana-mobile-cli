import { Command } from 'commander'
import { PORTAL_API_KEY_ENV } from './data-access/portal-api-key.ts'
import { PORTAL_URL_ENV } from './data-access/portal-targets.ts'
import type { PublishCommandOptions, PublishResumeCommandOptions } from './data-access/publish-types.ts'
import { runPublish } from './publish-feature-publish.ts'
import { runPublishResume } from './publish-feature-resume.ts'

export type PublishCommandDeps = {
  runPublish?: (options: PublishCommandOptions) => Promise<number>
  runPublishResume?: (options: PublishResumeCommandOptions) => Promise<number>
}

export function createPublishCommand({
  runPublish: runPublishCommand = runPublish,
  runPublishResume: runPublishResumeCommand = runPublishResume,
}: PublishCommandDeps = {}): Command {
  const publishCommand = new Command('publish')
    .description('Publish a release of an app to the Solana dApp Store')
    .argument('[apk]', 'Local APK path, or an HTTPS URL the portal downloads the APK from')
    .option('--whats-new <text>', 'What changed in this release (required)')
    .option('--keypair <path>', 'Solana keypair of the wallet that owns the app in the publisher portal (required)')
    .option('--api-key-stdin', `Read the portal API key from stdin instead of ${PORTAL_API_KEY_ENV}`)
    .option('--idempotency-key <key>', 'Idempotency key for safe retries (default: a new UUID)')
    .option('--rpc-url <url>', 'Solana RPC URL for the signer balance check (default: mainnet-beta)')
    .option('--portal-url <url>', `Publisher portal URL (default: ${PORTAL_URL_ENV} or the production portal)`)
    .option('--local-dev', 'Allow a localhost portal URL over plain HTTP and skip the balance check')
    .option('--verbose', 'Print every identifier the portal hands out')
    .action(async (apk: string | undefined, options: Omit<PublishCommandOptions, 'apk'>) => {
      if (apk === undefined && Object.keys(options).length === 0) {
        publishCommand.outputHelp()
        return
      }

      process.exitCode = await runPublishCommand({ ...options, apk })
    })

  publishCommand
    .command('resume')
    .description('Resume a publication that stopped after the portal created its release')
    .option('--release-id <id>', 'Release id of the publication to resume')
    .option('--session-id <id>', 'Publication session id of the publication to resume')
    .option('--keypair <path>', 'Solana keypair of the wallet that owns the app in the publisher portal (required)')
    .option('--api-key-stdin', `Read the portal API key from stdin instead of ${PORTAL_API_KEY_ENV}`)
    .option('--portal-url <url>', `Publisher portal URL (default: ${PORTAL_URL_ENV} or the production portal)`)
    .option('--local-dev', 'Allow a localhost portal URL over plain HTTP')
    .option('--verbose', 'Print every identifier the portal hands out')
    .action(async (options: PublishResumeCommandOptions) => {
      process.exitCode = await runPublishResumeCommand(options)
    })

  return publishCommand
}
