import { basename } from 'node:path'

export const APK_CONTENT_TYPE = 'application/vnd.android.package-archive'

export function ensureHttpsUrl(url: string): string {
  const trimmed = url.trim()

  if (!trimmed || trimmed.startsWith('https://')) {
    return trimmed
  }

  if (trimmed.startsWith('http://')) {
    return trimmed.replace(/^http:\/\//, 'https://')
  }

  return `https://${trimmed}`
}

/** The last path segment of a URL, or `release.apk` when there is none. */
export function inferFileNameFromUrl(url: string): string {
  try {
    const fileName = basename(new URL(url).pathname)
    return fileName.length > 0 ? fileName : 'release.apk'
  } catch {
    return 'release.apk'
  }
}

export function inferFileExtension(fileName: string): string {
  const extension = fileName.split('.').pop()?.trim().toLowerCase() || 'apk'
  return extension.replace(/[^a-z0-9]/g, '') || 'apk'
}

export function ensureApkFileName(fileName: string): string {
  return /\.apk$/i.test(fileName) ? fileName : `${fileName}.apk`
}

const MIME_TYPES: Record<string, string> = {
  apk: APK_CONTENT_TYPE,
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  json: 'application/json',
  mov: 'video/quicktime',
  mp4: 'video/mp4',
  png: 'image/png',
  svg: 'image/svg+xml',
  webm: 'video/webm',
  webp: 'image/webp',
}

export function inferMimeType(fileName: string): string {
  return MIME_TYPES[inferFileExtension(fileName)] ?? 'application/octet-stream'
}

const MIME_EXTENSIONS: Record<string, string> = {
  'application/json': 'json',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
}

/** The extension an upload is stored under: the file's own when it has one, else one for its MIME type. */
export function inferUploadFileExtension(fileName: string, mimeType: string): string {
  const byName = fileName.split('.').pop()?.trim().toLowerCase()

  if (byName && /^[a-z0-9]+$/.test(byName)) {
    return byName
  }

  const known = MIME_EXTENSIONS[mimeType]
  if (known) {
    return known
  }

  const subtype = mimeType.split('/')[1]?.split('+')[0]?.trim().toLowerCase()
  return subtype?.replace(/[^a-z0-9]/g, '') || 'bin'
}

/** Rewrites a file-permission error into advice; other errors are returned as they are. */
export function describeLocalFileError(filePath: string, error: unknown): Error {
  const code = isErrorWithCode(error) ? error.code : ''

  if (code === 'EPERM' || code === 'EACCES') {
    return new Error(
      `Cannot read the APK at ${filePath}: access was denied (${code}). On macOS, move it out of Downloads into your workspace or grant the terminal Full Disk Access, then retry.`,
    )
  }

  return error instanceof Error ? error : new Error(String(error))
}

function isErrorWithCode(error: unknown): error is { code: string } {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
}
