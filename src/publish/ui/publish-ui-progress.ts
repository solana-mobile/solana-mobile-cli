import { log as clackLog, spinner as clackSpinner } from '@clack/prompts'
import type { PublicationEvent, PublicationLogger, PublicationStep } from '../data-access/publish-types.ts'

type Phase = 'attest' | 'cleanup' | 'context' | 'ingestion' | 'mint' | 'source' | 'submit' | 'verify'

const PHASE_BY_STEP: Record<PublicationStep, Phase> = {
  'attestation.create': 'attest',
  'bundle.load': 'context',
  'cleanup.recover': 'cleanup',
  'cleanup.release': 'cleanup',
  'ingestion.create': 'ingestion',
  'ingestion.wait': 'ingestion',
  'mint.prepare': 'mint',
  'mint.save': 'mint',
  'mint.submit': 'mint',
  'session.load': 'context',
  'source.ready': 'source',
  'source.upload': 'source',
  'submit.store': 'submit',
  'verify.prepare': 'verify',
  'verify.submit': 'verify',
}

/** The step that ends each phase; its completion stops the phase spinner with a summary line. */
const PHASE_FINAL_STEP: Record<Phase, PublicationStep[]> = {
  attest: ['attestation.create'],
  cleanup: ['cleanup.release', 'cleanup.recover'],
  context: ['session.load'],
  ingestion: ['ingestion.wait'],
  mint: ['mint.save'],
  source: ['source.ready', 'source.upload'],
  submit: ['submit.store'],
  verify: ['verify.submit'],
}

/** The identifiers worth showing, in the order they are listed. */
const IDENTIFIER_LABELS: Array<[IdentifierKey, string]> = [
  ['releaseId', 'Release ID'],
  ['publicationSessionId', 'Publication session ID'],
  ['ingestionSessionId', 'Ingestion session ID'],
  ['mintAddress', 'Release mint address'],
  ['transactionSignature', 'Transaction signature'],
  ['requestUniqueId', 'Attestation request ID'],
  ['hubspotTicketId', 'Ticket ID'],
]

type IdentifierKey =
  | 'hubspotTicketId'
  | 'ingestionSessionId'
  | 'mintAddress'
  | 'publicationSessionId'
  | 'releaseId'
  | 'requestUniqueId'
  | 'transactionSignature'

export type PublicationIdentifiers = Partial<Record<IdentifierKey, string>>

export interface PublishProgressLog {
  info: (message: string) => void
  warn: (message: string) => void
}

export interface PublishProgressDependencies {
  /** Whether fine-grained upload and ingestion progress is shown; off without a terminal to keep logs short. */
  interactive?: boolean
  log?: PublishProgressLog
  spinner?: typeof clackSpinner
  /** Prints every identifier as the portal hands it out. */
  verbose?: boolean
}

export interface PublishProgress {
  /** Stops the active spinner and reports the failure; the identifiers collected so far are returned. */
  fail(message: string): PublicationIdentifiers
  /** Stops the active spinner after the workflow finished. */
  finish(): void
  identifiers(): PublicationIdentifiers
  logger: PublicationLogger
}

export function formatBytes(value: number): string {
  if (value < 1024) {
    return `${Math.round(value)} B`
  }

  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value
  let unitIndex = -1

  do {
    size /= 1024
    unitIndex += 1
  } while (size >= 1024 && unitIndex < units.length - 1)

  return `${size.toFixed(size >= 100 ? 0 : size >= 10 ? 1 : 2)} ${units[unitIndex]}`
}

/** The line a phase ends on: what the portal said, plus the detail worth keeping on screen. */
function describeCompletion(message: string, event: PublicationEvent): string {
  switch (event.step) {
    case 'source.upload':
      return event.bytesTotal !== undefined ? `${message} (${formatBytes(event.bytesTotal)})` : message
    case 'ingestion.wait':
      return event.androidPackage
        ? `${message}: ${event.androidPackage}${event.versionName ? ` ${event.versionName}` : ''}`
        : message
    case 'mint.save':
      return event.mintAddress ? `${message}: ${event.mintAddress}` : message
    case 'submit.store':
      return event.hubspotTicketId ? `${message} (ticket ${event.hubspotTicketId})` : message
    default:
      return message
  }
}

/** The spinner text while a phase runs, with the live upload or ingestion progress when there is any. */
function describeRunning(message: string, event: PublicationEvent, interactive: boolean): string {
  if (!interactive) {
    return message
  }

  if (event.step === 'source.upload' && event.bytesTotal && event.bytesUploaded !== undefined) {
    const percent = Math.round((event.bytesUploaded / event.bytesTotal) * 100)
    return `${message} ${formatBytes(event.bytesUploaded)} / ${formatBytes(event.bytesTotal)} (${percent}%)`
  }

  if (event.step === 'ingestion.wait' && event.ingestionProgress !== undefined) {
    return `${message} (${Math.round(event.ingestionProgress)}%)`
  }

  return message
}

/**
 * Renders the publication workflow as one clack spinner per phase, so the terminal ends with a line per
 * phase: upload, portal processing, release context, mint, collection verification, attestation and
 * submission. Warnings and verbose identifier lines are printed between phases without tearing the
 * spinner.
 */
export function createPublishProgress({
  interactive = Boolean(process.stdout.isTTY),
  log = { info: clackLog.info, warn: clackLog.warn },
  spinner = clackSpinner,
  verbose = false,
}: PublishProgressDependencies = {}): PublishProgress {
  const identifiers: PublicationIdentifiers = {}
  let active: { message: string; phase: Phase; spinner: ReturnType<typeof clackSpinner> } | undefined

  const withSpinnerPaused = (write: () => void) => {
    active?.spinner.clear()
    write()
    active?.spinner.start(active.message)
  }

  const collectIdentifiers = (event: PublicationEvent): string[] => {
    const lines: string[] = []

    for (const [key, label] of IDENTIFIER_LABELS) {
      const value = event[key]

      if (value && identifiers[key] !== value) {
        identifiers[key] = value
        lines.push(`${label}: ${value}`)
      }
    }

    return lines
  }

  const handle = (level: 'debug' | 'info' | 'warn', message: string, event: PublicationEvent) => {
    const verboseLines = collectIdentifiers(event)
    const phase = PHASE_BY_STEP[event.step]

    if (active && active.phase !== phase) {
      if (phase === 'cleanup') {
        // Cleanup only starts after a step failed: the phase that was running is the one that failed.
        active.spinner.error(event.error ?? active.message)
      } else {
        // The portal moved on without the phase's final step reporting completion.
        active.spinner.stop(active.message)
      }

      active = undefined
    }

    if (level === 'warn') {
      withSpinnerPaused(() => log.warn(message))
    }

    if (verbose && verboseLines.length > 0) {
      withSpinnerPaused(() => {
        for (const line of verboseLines) {
          log.info(line)
        }
      })
    }

    if (level === 'debug' && !interactive) {
      return
    }

    if (event.status === 'complete' && PHASE_FINAL_STEP[phase].includes(event.step)) {
      const completion = describeCompletion(message, event)

      if (active) {
        active.spinner.stop(completion)
        active = undefined
      } else {
        const done = spinner()
        done.start(completion)
        done.stop(completion)
      }

      return
    }

    const running = describeRunning(message, event, interactive)

    if (!active) {
      const next = spinner()
      next.start(running)
      active = { message: running, phase, spinner: next }
      return
    }

    active.message = running
    active.spinner.message(running)
  }

  return {
    fail(message) {
      if (active) {
        active.spinner.error(message)
        active = undefined
      }

      return { ...identifiers }
    },
    finish() {
      active?.spinner.stop(active.message)
      active = undefined
    },
    identifiers: () => ({ ...identifiers }),
    logger: {
      debug: (message, event) => handle('debug', message, event),
      info: (message, event) => handle('info', message, event),
      warn: (message, event) => handle('warn', message, event),
    },
  }
}
