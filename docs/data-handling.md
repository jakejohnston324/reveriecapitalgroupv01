# Data Handling

## Inventory: what we store, and for how long

| Data | Stored? | Where | Retention |
|---|---|---|---|
| OAuth access/refresh tokens | Yes — AES-256-GCM encrypted (envelope format, rotatable master key) | Postgres | Until disconnect; deleted immediately on disconnect |
| Email bodies / subjects | **No.** Fetched from the provider by message id, processed in worker memory, discarded | — | Seconds (lifetime of one job) |
| Email metadata (message id, thread id, sender address, received time) | Yes | Postgres `email_events` | Rolling; used for feedback learning and the dashboard |
| Classification result (category, confidence, needs-reply) | Yes — derived signal | Postgres `email_events` | Same |
| Sender profiles (relationship class, automation flags, reply counts, one-line tone hint) | Yes — derived signal | Postgres `sender_profiles` | Until disconnect |
| Writing-style profile (statistics + a ~200-word style guide) | Yes — derived from sent mail; the sampled emails themselves are discarded after the one-time analysis | Postgres `style_profiles` | Until disconnect |
| Meeting transcripts | **No.** Fetched from Recall.ai, summarized in memory; Recall media is purged via `delete_media` after summarization | — | Minutes |
| Meeting summaries (structured decisions/actions/follow-ups) | Yes | Postgres `meeting_summaries` | Until disconnect |
| Job payloads | Carry only ids, never content | Redis | Hours (queue retention) |

## Model usage

- LLM calls (classification, style profiling, draft writing, meeting
  summaries) go to the Anthropic API. Anthropic does not train models on API
  traffic. We perform no fine-tuning of any shared model on customer content.
- Prompts contain the minimum context needed for the task and are not logged
  by us.

## Security controls

- Tokens encrypted at rest with AES-256-GCM under a dedicated `MASTER_KEY`
  (32-byte key, versioned envelope format ready for KMS-managed rotation).
- All provider traffic over TLS. Webhook endpoints authenticate callers:
  Pub/Sub via shared token, Graph via `clientState`, Recall via shared token.
- Session cookies are HMAC-signed, httpOnly, SameSite=Lax, Secure in
  production.
- Postgres and Redis run in private networking in production; only the web
  process is public.

## Deletion

Disconnecting a mailbox (one click in settings):
1. Revokes the Google token (`oauth2.googleapis.com/revoke`); Microsoft has no
   app-initiated revocation endpoint, so we delete our token copy (severing
   access) and the user can additionally revoke via their Microsoft account
   portal.
2. Stops Gmail watch / deletes the Graph subscription.
3. Hard-deletes the connection row; Postgres cascades remove the style
   profile, sender profiles, email events, feedback, meetings, and summaries.
