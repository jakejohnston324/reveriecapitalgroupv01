import type { MailboxConnection } from '@prisma/client';
import { db } from '../db';
import { decryptSecret, encryptSecret } from '../crypto';
import { refreshGoogleToken } from './googleAuth';
import { refreshMsToken } from './msAuth';

const EXPIRY_MARGIN_MS = 120_000;

/**
 * Return a valid access token for the connection, refreshing (and persisting
 * the rotated token, encrypted) when it is within two minutes of expiry.
 * Marks the connection reauth_required if the refresh token has been revoked.
 */
export async function getAccessToken(conn: MailboxConnection): Promise<string> {
  if (conn.tokenExpiresAt.getTime() - Date.now() > EXPIRY_MARGIN_MS) {
    return decryptSecret(conn.accessTokenEnc);
  }
  if (!conn.refreshTokenEnc) {
    await markReauthRequired(conn.id);
    throw new Error(`Connection ${conn.id} has no refresh token; re-auth required`);
  }
  const refreshToken = decryptSecret(conn.refreshTokenEnc);
  try {
    const fresh =
      conn.provider === 'google'
        ? await refreshGoogleToken(refreshToken)
        : await refreshMsToken(refreshToken);
    const updated = await db.mailboxConnection.update({
      where: { id: conn.id },
      data: {
        accessTokenEnc: encryptSecret(fresh.access_token),
        // Microsoft rotates refresh tokens on every use; Google usually doesn't return one
        ...(fresh.refresh_token ? { refreshTokenEnc: encryptSecret(fresh.refresh_token) } : {}),
        tokenExpiresAt: new Date(Date.now() + fresh.expires_in * 1000),
        status: 'active',
      },
    });
    conn.accessTokenEnc = updated.accessTokenEnc;
    conn.tokenExpiresAt = updated.tokenExpiresAt;
    return fresh.access_token;
  } catch (err) {
    if ((err as { reauthRequired?: boolean }).reauthRequired) {
      await markReauthRequired(conn.id);
    }
    throw err;
  }
}

async function markReauthRequired(connectionId: string): Promise<void> {
  await db.mailboxConnection.update({
    where: { id: connectionId },
    data: { status: 'reauth_required' },
  });
}
