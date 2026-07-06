import { createHash } from 'node:crypto';
import { env } from '../env';
import { randomToken } from '../crypto';
import type { TokenResponse } from './googleAuth';

// Mail.ReadWrite covers read/label/draft; Mail.Send is separate on Graph and
// is needed to deliver meeting summaries from the user's own mailbox.
export const MS_SCOPES = [
  'openid',
  'email',
  'profile',
  'offline_access',
  'User.Read',
  'Mail.ReadWrite',
  'Mail.Send',
  'Calendars.Read',
];

function msBase(): string {
  return `https://login.microsoftonline.com/${env('MS_TENANT', 'common')}/oauth2/v2.0`;
}

export function msRedirectUri(): string {
  return `${env('APP_URL')}/api/auth/microsoft/callback`;
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomToken(48);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function buildMsAuthUrl(state: string, codeChallenge: string): string {
  const params = new URLSearchParams({
    client_id: env('MS_CLIENT_ID'),
    redirect_uri: msRedirectUri(),
    response_type: 'code',
    response_mode: 'query',
    scope: MS_SCOPES.join(' '),
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
  });
  return `${msBase()}/authorize?${params}`;
}

export async function exchangeMsCode(code: string, codeVerifier: string): Promise<TokenResponse> {
  const res = await fetch(`${msBase()}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env('MS_CLIENT_ID'),
      client_secret: env('MS_CLIENT_SECRET'),
      redirect_uri: msRedirectUri(),
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
      scope: MS_SCOPES.join(' '),
    }),
  });
  if (!res.ok) throw new Error(`Microsoft token exchange failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as TokenResponse;
}

export async function refreshMsToken(refreshToken: string): Promise<TokenResponse> {
  const res = await fetch(`${msBase()}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: env('MS_CLIENT_ID'),
      client_secret: env('MS_CLIENT_SECRET'),
      grant_type: 'refresh_token',
      scope: MS_SCOPES.join(' '),
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    const err = new Error(`Microsoft token refresh failed: ${res.status} ${body}`);
    (err as Error & { reauthRequired?: boolean }).reauthRequired =
      body.includes('invalid_grant') || body.includes('interaction_required');
    throw err;
  }
  return (await res.json()) as TokenResponse;
}

export async function getMsUserInfo(
  accessToken: string,
): Promise<{ email: string; name?: string }> {
  const res = await fetch('https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName,displayName', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`Graph /me failed: ${res.status}`);
  const data = (await res.json()) as { mail?: string; userPrincipalName: string; displayName?: string };
  return { email: (data.mail ?? data.userPrincipalName).toLowerCase(), name: data.displayName };
}
