export function env(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function envOptional(name: string): string | undefined {
  const value = process.env[name];
  return value === '' ? undefined : value;
}

export const models = {
  classify: () => env('CLASSIFY_MODEL', 'claude-haiku-4-5-20251001'),
  draft: () => env('DRAFT_MODEL', 'claude-sonnet-5'),
};
