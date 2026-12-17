import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getIsolationScope } from '@sentry/core'
import { createApp } from '../src/app.ts'
import {
  pickTelemetryAttributes,
  setTelemetryAttributes,
  type TelemetryClientOptions,
  toCrashEvent,
  toPackagePath,
} from '../src/telemetry/data-access/telemetry-client.ts'
import {
  defaultTelemetrySettingsPath,
  getTelemetryEnvOverride,
  readTelemetrySettings,
  writeTelemetrySettings,
} from '../src/telemetry/data-access/telemetry-settings.ts'
import { runTelemetry, type StartTelemetryOptions, startTelemetry } from '../src/telemetry/telemetry-feature-index.ts'

const metadata = { description: 'test', name: 'solana-mobile', version: '1.2.3' }

function settingsPath() {
  return join(mkdtempSync(join(tmpdir(), 'solana-mobile-telemetry-')), 'telemetry.json')
}

function start(overrides: Partial<StartTelemetryOptions> = {}) {
  const started: TelemetryClientOptions[] = []
  let prompted = 0
  const result = startTelemetry({
    dsn: 'https://key@example.com/1',
    env: {},
    initClient: (options) => {
      started.push(options)
    },
    isInteractive: true,
    metadata,
    promptConsent: async () => {
      prompted++
      return true
    },
    settingsPath: settingsPath(),
    ...overrides,
  })

  return { prompted: () => prompted, result, started }
}

describe('telemetry settings', () => {
  test('stores settings under XDG_CONFIG_HOME', () => {
    expect(defaultTelemetrySettingsPath({ XDG_CONFIG_HOME: '/xdg' })).toBe(
      join('/xdg', 'solana-mobile', 'telemetry.json'),
    )
  })

  test('falls back to ~/.config', () => {
    expect(defaultTelemetrySettingsPath({})).toEndWith(join('.config', 'solana-mobile', 'telemetry.json'))
  })

  test('lets the environment turn telemetry off or on, with off winning', () => {
    expect(getTelemetryEnvOverride({})).toBeUndefined()
    expect(getTelemetryEnvOverride({ DO_NOT_TRACK: '1' })).toBe(false)
    expect(getTelemetryEnvOverride({ SOLANA_MOBILE_TELEMETRY: '0' })).toBe(false)
    expect(getTelemetryEnvOverride({ SOLANA_MOBILE_TELEMETRY: '1' })).toBe(true)
    expect(getTelemetryEnvOverride({ DO_NOT_TRACK: '1', SOLANA_MOBILE_TELEMETRY: '1' })).toBe(false)
  })

  test('reads a corrupted settings file as never asked', async () => {
    const path = settingsPath()
    await Bun.write(path, '{not json')

    expect(await readTelemetrySettings(path)).toBeUndefined()
  })
})

describe('crash events', () => {
  test('cuts frame paths down to the package file', () => {
    expect(toPackagePath('/Users/alice/.npm/_npx/abc/node_modules/solana-mobile/dist/cli.mjs')).toBe(
      'solana-mobile/dist/cli.mjs',
    )
    expect(toPackagePath('C:\\Users\\alice\\node_modules\\commander\\lib\\command.js')).toBe('commander/lib/command.js')
    expect(toPackagePath('node:internal/process/task_queues')).toBe('node:internal/process/task_queues')
    expect(toPackagePath('/work/secret-project/src/cli.ts')).toBe('cli.ts')
  })

  test('keeps only the error type and frames', () => {
    const event = toCrashEvent({
      exception: {
        values: [
          {
            stacktrace: {
              frames: [
                {
                  abs_path: '/work/app/node_modules/solana-mobile/dist/cli.mjs',
                  context_line: 'secret',
                  filename: '/work/app/node_modules/solana-mobile/dist/cli.mjs',
                  function: 'runCreate',
                  lineno: 812,
                },
              ],
            },
            type: 'Error',
            value: 'getaddrinfo ENOTFOUND internal.example.corp',
          },
        ],
      },
      extra: { __serialized__: { path: '/work/app' } },
      message: '/work/app',
      server_name: 'alice-laptop',
      tags: { command: 'create', hostname: 'alice-laptop', server_name: 'alice-laptop' },
      type: undefined,
      user: { username: 'alice' },
    })
    const json = JSON.stringify(event)

    expect(event.exception?.values?.[0]?.stacktrace?.frames?.[0]?.filename).toBe('solana-mobile/dist/cli.mjs')
    expect(event.tags).toEqual({ command: 'create' })
    for (const leak of ['/work/app', 'alice', 'internal.example.corp', 'secret']) {
      expect(json).not.toContain(leak)
    }
  })
})

describe('telemetry attributes', () => {
  test('drops anything outside the allowlist', () => {
    expect(
      pickTelemetryAttributes({ command: 'create', count: 1, hostname: 'alice-laptop', template: 'custom' }),
    ).toEqual({ command: 'create', template: 'custom' })
    expect(pickTelemetryAttributes(undefined)).toEqual({})
  })

  test('only puts allowed keys on the scope, as metric attributes and crash tags', () => {
    setTelemetryAttributes({ command: 'doctor', ...({ hostname: 'alice-laptop' } as object) })

    // The isolation scope is process-wide and other test files write to it, so check keys, not the whole object
    const { attributes, tags } = getIsolationScope().getScopeData()

    expect(attributes.command).toBe('doctor')
    expect(tags.command).toBe('doctor')
    expect(attributes).not.toHaveProperty('hostname')
    expect(tags).not.toHaveProperty('hostname')
  })
})

describe('startTelemetry', () => {
  test('asks once on the first interactive run and saves the answer', async () => {
    const path = settingsPath()
    const first = start({ settingsPath: path })

    expect(await first.result).toBe(true)
    expect(first.prompted()).toBe(1)

    const second = start({ settingsPath: path })

    expect(await second.result).toBe(true)
    expect(second.prompted()).toBe(0)
    expect(second.started[0]?.installId).toBe((await readTelemetrySettings(path))?.installId as string)
  })

  test('saves a no and never starts the client', async () => {
    const path = settingsPath()
    const run = start({ promptConsent: async () => false, settingsPath: path })

    expect(await run.result).toBe(false)
    expect(run.started).toHaveLength(0)
    expect((await readTelemetrySettings(path))?.enabled).toBe(false)
  })

  test('never prompts without a terminal or in CI', async () => {
    for (const overrides of [{ isInteractive: false }, { env: { CI: 'true' } }]) {
      const run = start(overrides)

      expect(await run.result).toBe(false)
      expect(run.prompted()).toBe(0)
    }
  })

  test('honors DO_NOT_TRACK over a saved yes', async () => {
    const path = settingsPath()
    await writeTelemetrySettings(path, { enabled: true, installId: 'abc', promptedAt: 'now' })
    const run = start({ env: { DO_NOT_TRACK: '1' }, settingsPath: path })

    expect(await run.result).toBe(false)
    expect(run.started).toHaveLength(0)
  })

  test('starts without prompting when SOLANA_MOBILE_TELEMETRY=1, and without an install id when never asked', async () => {
    const run = start({ env: { SOLANA_MOBILE_TELEMETRY: '1' }, isInteractive: false })

    expect(await run.result).toBe(true)
    expect(run.prompted()).toBe(0)
    expect(run.started[0]?.installId).toBeUndefined()
  })

  test('never sends without a DSN', async () => {
    const run = start({ dsn: '' })

    expect(await run.result).toBe(false)
    expect(run.started).toHaveLength(0)
  })

  test('never throws when the settings cannot be written', async () => {
    // A path below a regular file fails with ENOTDIR on every OS
    const file = settingsPath()
    writeFileSync(file, '')
    const run = start({ settingsPath: join(file, 'telemetry.json') })

    expect(await run.result).toBe(false)
  })
})

describe('telemetry command', () => {
  test('enables and disables while keeping the install id', async () => {
    const path = settingsPath()
    const log = console.log
    console.log = () => {}

    try {
      await runTelemetry('enable', { env: {}, settingsPath: path })
      const enabled = await readTelemetrySettings(path)
      await runTelemetry('disable', { env: {}, settingsPath: path })
      const disabled = await readTelemetrySettings(path)

      expect(enabled?.enabled).toBe(true)
      expect(disabled?.enabled).toBe(false)
      expect(disabled?.installId).toBe(enabled?.installId as string)
    } finally {
      console.log = log
    }
  })

  test('does not start telemetry for the telemetry command itself', async () => {
    let startCalled = false
    const app = createApp({
      checkForNewerVersion: async () => undefined,
      runTelemetry: async () => {},
      startTelemetry: async () => {
        startCalled = true
        return false
      },
    })

    await app.parseAsync(['node', 'solana-mobile', 'telemetry', 'status'])

    expect(startCalled).toBe(false)
  })

  test('starts telemetry before other commands', async () => {
    let startCalled = false
    const app = createApp({
      checkForNewerVersion: async () => undefined,
      runEmulatorList: async () => {},
      startTelemetry: async () => {
        startCalled = true
        return false
      },
    })

    await app.parseAsync(['node', 'solana-mobile', 'emulator', 'list'])

    expect(startCalled).toBe(true)
  })
})
