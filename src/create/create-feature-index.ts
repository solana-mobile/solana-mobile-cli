import { existsSync } from 'node:fs'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { cancel, intro, isCancel, log, note, outro, select, text } from '@clack/prompts'
import {
  type CreateAppArgs,
  createApp,
  detectInvokedPackageManager,
  fetchTemplateData,
  finalNote,
  getAppInfo,
  listTemplateIds,
  listTemplates,
  listVersions,
  type MenuConfig,
  type PackageManager,
  type Template,
  type TemplateJsonTemplate,
} from 'create-solana-dapp'
import { setTelemetryAttributes } from '../telemetry/data-access/telemetry-client.ts'
import { CUSTOM_TEMPLATES_URL } from './data-access/template-catalog.ts'
import { projectNameSchema, validateProjectName, validateProjectPath } from './data-access/validate-project-name.ts'

const SOLANA_MOBILE_MENU_CONFIG: MenuConfig = [
  {
    description: 'Solana Mobile templates',
    groups: ['mobile'],
    id: 'solana-mobile',
    keywords: [],
    name: 'Solana Mobile',
  },
]

type CreateOptions = {
  dryRun?: boolean
  listTemplateIds?: boolean
  listTemplates?: boolean
  listVersions?: boolean
  minimal?: boolean
  packageManager?: PackageManager
  projectPath?: string
  skipGit?: boolean
  skipInit?: boolean
  skipInstall?: boolean
  template?: string
  templateOptions?: string[]
  verbose?: boolean
}
export type CreateCommandOptions = CreateOptions

export type CreateSolanaDappApi = {
  createApp: typeof createApp
  detectInvokedPackageManager: typeof detectInvokedPackageManager
  fetchTemplateData: typeof fetchTemplateData
  finalNote: typeof finalNote
  getAppInfo: typeof getAppInfo
  listTemplateIds: typeof listTemplateIds
  listTemplates: typeof listTemplates
  listVersions: typeof listVersions
  validateProjectName: typeof validateProjectName
}

type RunCreateOptions = {
  createSolanaDapp?: CreateSolanaDappApi
  exit?: (code: number) => void
  promptProjectName?: (createSolanaDapp: CreateSolanaDappApi, template: Template) => Promise<string | undefined>
  selectTemplate?: (templates: TemplateJsonTemplate[]) => Promise<Template | undefined>
}

const createSolanaDappApi = {
  createApp,
  detectInvokedPackageManager,
  fetchTemplateData,
  finalNote,
  getAppInfo,
  listTemplateIds,
  listTemplates,
  listVersions,
  validateProjectName,
} satisfies CreateSolanaDappApi

export async function runCreate(
  options: CreateCommandOptions,
  {
    createSolanaDapp: injectedCreateSolanaDapp,
    exit = process.exit,
    promptProjectName: promptProjectNameInput = promptProjectName,
    selectTemplate = selectCustomTemplate,
  }: RunCreateOptions = {},
) {
  // create-solana-dapp's task runner never stops its spinner when a task throws, and the spinner's
  // interval and raw-mode stdin block keep the event loop alive. Once createApp has started, a
  // failure has to exit the process explicitly or the CLI hangs until it is interrupted.
  let createAppStarted = false

  try {
    const createSolanaDapp = injectedCreateSolanaDapp ?? createSolanaDappApi
    const packageManager = options.packageManager ?? createSolanaDapp.detectInvokedPackageManager()

    if (options.listVersions) {
      createSolanaDapp.listVersions()
      return
    }

    // The positional is a path whose last segment flows into the generated package.json and the
    // rename search key, so that segment must pass the same validation as the interactive prompt.
    // Validate before fetching template data so a network failure can't mask the name error, but
    // not for the informational list commands, which don't create anything.
    const isListCommand = options.listTemplateIds || options.listTemplates
    if (options.projectPath && !isListCommand) {
      const pathError = validateProjectPath(options.projectPath)
      if (pathError) {
        throw new Error(pathError)
      }
    }

    const { templates } = await createSolanaDapp.fetchTemplateData({
      config: SOLANA_MOBILE_MENU_CONFIG,
      url: CUSTOM_TEMPLATES_URL,
      verbose: options.verbose ?? false,
    })

    if (options.listTemplates) {
      createSolanaDapp.listTemplates({ templates })
      return
    }

    if (options.listTemplateIds) {
      console.log(JSON.stringify(createSolanaDapp.listTemplateIds({ templates })))
      return
    }

    intro('solana-mobile create')

    const template = options.template ? resolveTemplate(options.template, templates) : await selectTemplate(templates)

    if (!template) {
      process.exitCode = 1
      return
    }

    // Local and external templates are reported as `custom`, so their names and paths never leave the machine
    setTelemetryAttributes({
      template: templates.includes(template as TemplateJsonTemplate) ? template.name : 'custom',
    })

    const projectPath = options.projectPath ?? (await promptProjectNameInput(createSolanaDapp, template))

    if (!projectPath) {
      process.exitCode = 1
      return
    }

    // `create /tmp/my-app` and `create ./apps/my-app` create the project there under the name `my-app`
    const targetDirectory = resolve(process.cwd(), projectPath)
    const projectName = basename(targetDirectory)
    const createArgs: CreateAppArgs = {
      app: createSolanaDapp.getAppInfo(),
      dryRun: options.dryRun ?? false,
      name: projectName,
      packageManager,
      // When the package manager was only detected, createApp may switch to one the template
      // requires; an explicitly selected mismatch fails instead.
      packageManagerExplicit: options.packageManager !== undefined,
      skipGit: options.skipGit ?? false,
      skipInit: options.skipInit ?? false,
      skipInstall: options.skipInstall ?? false,
      targetDirectory,
      template,
      templateOptions: options.templateOptions ?? [],
      verbose: options.verbose ?? false,
    }

    if (options.dryRun) {
      note(JSON.stringify(createArgs, undefined, 2), 'Arguments')
      outro('Dry run was used, no changes were made')
      return
    }

    if (options.verbose) {
      log.warn('Verbose output enabled')
      log.message(JSON.stringify(createArgs, undefined, 2))
    }

    createAppStarted = true
    const instructions = await createSolanaDapp.createApp(createArgs)

    note(
      createSolanaDapp.finalNote({
        ...createArgs,
        instructions,
        target: displayTarget(createArgs.targetDirectory),
      }),
      'Installation successful',
    )

    outro('Good luck with your project!')
  } catch (error) {
    cancel(`${error}`)
    process.exitCode = 1

    // Errors raised before createApp leave no spinner behind, so those return normally and let
    // stdout flush. clack registers its own `exit` listener, which restores the terminal.
    if (createAppStarted) {
      exit(1)
    }
  }
}

// The success note shows a `cd` path: `./my-app` inside the working directory, the absolute path
// outside it. A substring replacement of the working directory would turn a sibling such as
// `/work/application/my-app` from `/work/app` into `.lication/my-app`. Only the last segment is
// a validated project name, so a parent segment may contain spaces or `$`; `finalNote` prints the
// path into `cd` as-is, so it is shell-quoted here to stay copy-paste safe.
export function displayTarget(targetDirectory: string, cwd = process.cwd(), platform = process.platform): string {
  const relativeTarget = relative(cwd, targetDirectory)
  const target = relativeTarget.startsWith('..') || isAbsolute(relativeTarget) ? targetDirectory : `./${relativeTarget}`

  return shellQuote(target, platform)
}

// Mirrors create-solana-dapp's own `shellQuote`, which it does not export: single quotes take
// every character literally in POSIX shells, Windows shells only know double quotes. A backslash
// is a path separator on Windows but an escape character in POSIX shells, so it is only safe to
// leave bare on Windows.
function shellQuote(value: string, platform: NodeJS.Platform): string {
  const safe = platform === 'win32' ? /^[\w./\\:-]+$/ : /^[\w./:-]+$/
  if (safe.test(value)) {
    return value
  }

  return platform === 'win32' ? `"${value.replaceAll('"', '""')}"` : `'${value.replaceAll("'", String.raw`'\''`)}'`
}

// Templates from the catalog are named with a plain slug, but external (`org/repo`) templates keep
// their raw reference as the name, so take the last path segment. Anything that still isn't a valid
// project name is dropped rather than rewritten: an invalid pre-fill is worse than none, because it
// has to be cleared before the prompt will accept anything.
export function getInitialProjectName(template: Template): string | undefined {
  const candidate = template.name.replace(/\/+$/, '').split('/').pop()

  return candidate && projectNameSchema.safeParse(candidate).success ? candidate : undefined
}

async function promptProjectName(createSolanaDapp: CreateSolanaDappApi, template: Template) {
  const projectName = await text({
    // Pre-fill from the selected template, so accepting the defaults all the way through gets a
    // working app
    initialValue: getInitialProjectName(template),
    message: 'Enter project name',
    validate: (value) => createSolanaDapp.validateProjectName(value ?? '') ?? undefined,
  })

  if (isCancel(projectName)) {
    cancel('Operation cancelled.')
    return undefined
  }

  return projectName
}

async function selectCustomTemplate(templates: TemplateJsonTemplate[]) {
  const template = await select<TemplateJsonTemplate>({
    message: 'Select a template',
    options: templates.map((template) => ({
      hint: template.description,
      label: template.name,
      value: template,
    })),
  })

  if (isCancel(template)) {
    cancel('Operation cancelled.')
    return undefined
  }

  return template
}

// Mirrors the path forms create-solana-dapp's own `findTemplate` treats as local. A bare `foo/bar`
// stays an external GitHub reference, so a local template always needs an explicit `./` or an
// absolute path (`/` or, on Windows, a drive letter).
function isLocalTemplatePath(templateName: string): boolean {
  return isAbsolute(templateName) || /^\.\.?[\\/]/.test(templateName)
}

// create-solana-dapp copies `local:` templates from disk instead of downloading them. Without this
// branch a filesystem path falls through to the `gh:` default below and the clone fails.
function resolveLocalTemplate(templateName: string): Template {
  const absolutePath = isAbsolute(templateName) ? templateName : resolve(process.cwd(), templateName)

  if (!existsSync(absolutePath)) {
    throw new Error(`Local template path does not exist: ${absolutePath}`)
  }

  log.warn(
    'Please install templates you trust and have verified. This feature is only intended for local development and not to clone official templates.',
  )

  return {
    description: `${templateName} (local)`,
    id: `local:${absolutePath}`,
    name: templateName,
  }
}

function resolveTemplate(templateName: string, templates: TemplateJsonTemplate[]): Template {
  if (isLocalTemplatePath(templateName)) {
    return resolveLocalTemplate(templateName)
  }

  const template = templates.find(
    (template) =>
      template.name === templateName ||
      template.path === templateName ||
      template.id === templateName ||
      template.id.endsWith(`/${templateName}`),
  )

  if (template) {
    return template
  }

  return {
    description: `${templateName} (external)`,
    id: templateName.includes(':') ? templateName : `gh:${templateName}`,
    name: templateName,
  }
}
