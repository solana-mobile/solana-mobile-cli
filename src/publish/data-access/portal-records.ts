export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

export function readDeep(value: unknown, propertyPath: string): unknown {
  let current: unknown = value

  for (const part of propertyPath.split('.')) {
    if (!isRecord(current)) {
      return undefined
    }

    current = current[part]
  }

  return current
}

export function firstString(value: unknown, paths: string[]): string | undefined {
  for (const propertyPath of paths) {
    const candidate = readDeep(value, propertyPath)

    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate
    }
  }

  return undefined
}

export function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback
}

export function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}
