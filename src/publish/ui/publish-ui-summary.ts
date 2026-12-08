import type { PublicationWorkflowResult } from '../data-access/publish-types.ts'
import type { PublicationIdentifiers } from './publish-ui-progress.ts'

/** The lines shown once a release is in review. */
export function formatPublicationSummary(result: PublicationWorkflowResult): string {
  const { androidPackage, versionName } = result.publicationBundle.release
  const lines = [`${androidPackage} ${versionName} is now in review.`]
  const details: Array<[string, string | undefined]> = [
    ['Release mint address', result.releaseMintAddress],
    ['Collection mint address', result.collectionMintAddress],
    ['Ticket ID', result.hubspotTicketId],
  ]

  for (const [label, value] of details) {
    if (value) {
      lines.push(`${label}: ${value}`)
    }
  }

  return lines.join('\n')
}

/** The command that picks a failed publication up again, when the portal already created a release. */
export function formatResumeHint(identifiers: PublicationIdentifiers, formatCommand: (command: string) => string) {
  if (identifiers.releaseId) {
    return `Resume with: ${formatCommand(`publish resume --release-id ${identifiers.releaseId} --keypair <path>`)}`
  }

  if (identifiers.publicationSessionId) {
    return `Resume with: ${formatCommand(`publish resume --session-id ${identifiers.publicationSessionId} --keypair <path>`)}`
  }

  return undefined
}
