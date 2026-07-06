import {
  db,
  encryptSecret,
  enqueue,
  exchangeGoogleCode,
  exchangeMsCode,
  getGoogleUserInfo,
  getMsUserInfo,
  GOOGLE_SCOPES,
  MS_SCOPES,
  QUEUE,
  type BootstrapConnectionJob,
  type Provider,
  type TokenResponse,
} from '@inboxpilot/core';

/**
 * Shared OAuth callback: validate state, exchange the code, store the
 * connection with encrypted tokens, and kick off the bootstrap pipeline
 * (labels -> watch -> style ingest -> backfill -> calendar).
 */
export async function completeOAuth(
  provider: Provider,
  code: string,
  state: string,
): Promise<{ userId: string }> {
  const stateRow = await db.oAuthState.findUnique({ where: { state } });
  if (stateRow) await db.oAuthState.delete({ where: { state } });
  if (!stateRow || stateRow.provider !== provider || stateRow.expiresAt < new Date()) {
    throw new Error('Invalid or expired OAuth state');
  }

  let tokens: TokenResponse;
  let info: { email: string; name?: string };
  if (provider === 'google') {
    tokens = await exchangeGoogleCode(code);
    info = await getGoogleUserInfo(tokens.access_token);
  } else {
    tokens = await exchangeMsCode(code, stateRow.codeVerifier ?? '');
    info = await getMsUserInfo(tokens.access_token);
  }

  const user = stateRow.userId
    ? await db.user.findUniqueOrThrow({ where: { id: stateRow.userId } })
    : await db.user.upsert({
        where: { email: info.email },
        create: { email: info.email, name: info.name },
        update: { name: info.name ?? undefined },
      });

  const tokenData = {
    accessTokenEnc: encryptSecret(tokens.access_token),
    ...(tokens.refresh_token ? { refreshTokenEnc: encryptSecret(tokens.refresh_token) } : {}),
    tokenExpiresAt: new Date(Date.now() + tokens.expires_in * 1000),
    scopes: provider === 'google' ? GOOGLE_SCOPES : MS_SCOPES,
    status: 'active' as const,
  };

  const connection = await db.mailboxConnection.upsert({
    where: {
      provider_providerAccountEmail: { provider, providerAccountEmail: info.email },
    },
    create: {
      userId: user.id,
      provider,
      providerAccountEmail: info.email,
      ...tokenData,
    },
    update: tokenData,
  });

  await enqueue(QUEUE.maintenance, 'bootstrap-connection', {
    connectionId: connection.id,
  } satisfies BootstrapConnectionJob);

  return { userId: user.id };
}
