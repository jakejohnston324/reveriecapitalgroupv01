# Architecture Plan — AI Email & Meeting Assistant (Fyxer-style)

Status: **implemented.** This document describes the system as built; see
[README.md](./README.md) for setup and deployment instructions.

## 1. Stack

| Layer | Choice | Why |
|---|---|---|
| Language / runtime | TypeScript on Node 20, pnpm monorepo (`apps/web`, `apps/worker`, `packages/core`) | One language across API, workers, and provider SDKs; shared types for job payloads |
| Web/API | Next.js (App Router) | Hosts the ~3-screen onboarding UI, OAuth callback routes, and webhook endpoints in one deployable |
| Background jobs | BullMQ on Redis | Retries with backoff, per-queue concurrency, delayed jobs (needed for label-feedback polling and bot scheduling) |
| Database | Postgres via Prisma | Relational fits sender/style/feedback data; Prisma migrations |
| LLM | Claude API — Haiku for classification (cheap, high-volume), Sonnet for style profiling + draft writing | Anthropic does not train on API data, which matches the privacy stance |
| Meeting bot | Recall.ai | Single API for Meet + Teams + Zoom bots, transcription included, webhook on completion |
| Deploy | Docker images → Fly.io (or Render): `web` (public) + `worker` (private) + managed Postgres + Redis | Real always-on service, webhooks need a stable public URL |
| Secrets/crypto | OAuth tokens encrypted at rest with AES-256-GCM, data key from `MASTER_KEY` env (KMS-ready envelope format) | Marketplace verification requirement |

## 2. Data model (Postgres)

Guiding rule: **we store metadata and derived signals, never email bodies.** Bodies are fetched from the provider by message ID at processing time, held in memory, and discarded.

```
users
  id, email, name, created_at

mailbox_connections            -- one row per connected Gmail/Outlook account; a user can have both
  id, user_id, provider ('google'|'microsoft'), provider_account_email
  access_token_enc, refresh_token_enc, token_expires_at, scopes[]
  sync_cursor          -- Gmail historyId / Graph deltaLink
  watch_expires_at     -- Gmail watch() / Graph subscription renewal deadline
  label_map JSONB      -- our category -> provider label ID / Outlook category name
  status ('active'|'reauth_required'|'disconnected')

style_profiles                 -- one per mailbox, built from sent mail at onboarding
  id, connection_id
  formality_score (0-1), greeting_patterns[], signoff_patterns[]
  avg_sentence_len, avg_reply_len_words, contraction_ratio
  common_phrases[], punctuation_habits JSONB   -- e.g. "uses em-dashes", "lowercase greetings"
  style_prompt TEXT    -- pre-rendered system-prompt block used verbatim at draft time
  sample_count, built_at

sender_profiles                -- per (connection, counterparty); powers relationship-aware tone + automation demotion
  id, connection_id, sender_email, sender_domain
  relationship ('colleague'|'client_external'|'vendor'|'personal'|'automated'|'unknown')
  is_automated BOOL, automation_signals[]      -- list-unsubscribe header, no-reply pattern, bulk precedence
  emails_received, emails_replied, user_reply_rate
  tone_hint TEXT       -- LLM one-liner: "casual, first names, short replies"
  last_interaction_at

email_events                   -- audit/learning record; METADATA ONLY, no subject/body text
  id, connection_id, provider_message_id, provider_thread_id
  sender_email, received_at
  category ('to_respond'|'action_needed'|'fyi'|'marketing'|'low_priority')
  confidence FLOAT, model_used, classified_at
  draft_created BOOL, provider_draft_id
  user_corrected_category      -- filled by the feedback poller when the user re-labels

classification_feedback        -- distilled corrections used as few-shot signal
  id, connection_id, sender_email, predicted, corrected, created_at

meetings
  id, connection_id, provider_event_id, meeting_url, platform ('meet'|'teams')
  starts_at, title, attendees JSONB (emails only)
  recall_bot_id, status ('scheduled'|'bot_joined'|'transcribing'|'summarized'|'failed'|'skipped')

meeting_summaries
  id, meeting_id
  summary JSONB        -- {decisions[], action_items[{owner, task, due}], follow_ups[], overview}
  delivered_to[], delivered_at
  -- transcript itself is NOT stored; deleted from Recall after summarization

oauth_states               -- CSRF state + PKCE verifier for in-flight OAuth flows
job_audit                   -- job name, entity id, outcome, error — no content
```

## 3. Job pipeline (BullMQ queues)

```
                    Gmail Pub/Sub push ─┐
                                        ├─> POST /api/webhooks/{gmail|graph}  (verify, ack fast)
                 MS Graph change notif ─┘                 │
                                                          v
                                                 queue: mailbox-sync
                                     (history.list / delta query from sync_cursor,
                                      emits one job per genuinely-new inbound message)
                                                          │
                                                          v
                                                 queue: classify-email
                              fetch full message from provider (in memory) ──> heuristics first:
                              no-reply/list-unsubscribe/bulk headers => 'marketing'/'low_priority'
                              without an LLM call; otherwise Haiku classifies using
                              {email content, sender_profile, recent feedback for that sender}
                                                          │
                                        apply provider label/category (visible in native inbox)
                                        upsert sender_profile, write email_event
                                                          │
                                          category == 'to_respond'? ──> queue: draft-reply
                                                          │
                                                          v
                                                 queue: draft-reply
                              fetch thread (in memory) + style_profile.style_prompt
                              + sender tone_hint => Sonnet writes reply
                              => save via drafts.create / Graph createReply (never send)
```

Supporting queues:

- **`style-ingest`** — on connect: pull last 300 sent messages (paginated, in memory), strip quoted text/signature blocks, Sonnet distills the style profile in batches, render `style_prompt`, discard raw content. Target < 90s so it finishes within the "2-minute setup" window.
- **`feedback-poll`** — every 6h per connection: sample recent `email_events`, read the message's current labels; if the user moved it, record `classification_feedback` (used as few-shot corrections for that sender/domain going forward).
- **`calendar-sync`** — Google Calendar watch / Graph subscription on the calendar; for events with a Meet/Teams URL, create a Recall.ai bot scheduled at start time (respecting a per-user auto-join setting).
- **`meeting-summarize`** — Recall webhook fires on `done`: fetch transcript, Sonnet produces structured JSON summary, render email, send from the user's own mailbox to attendees (per user setting: all attendees vs. self only), store summary JSON, delete the transcript from Recall.
- **`token-refresh` / `watch-renew`** — cron: refresh OAuth tokens ahead of expiry; renew Gmail `watch()` (7-day max) and Graph subscriptions (~3-day max).

All queues: exponential backoff, dead-letter queue, idempotency keyed on `provider_message_id` (webhooks deliver at-least-once).

## 4. Provider integrations

**Google (one OAuth app, incremental auth)**
- Scopes: `gmail.modify` (read, label, create drafts — deliberately not full `mail.google.com`), `calendar.events.readonly`, `userinfo.email`.
- New mail: `users.watch` → Pub/Sub topic → push subscription to our webhook; diff via `history.list` from stored `historyId`.
- Labels: create `⚡ To Respond`, `📋 Action Needed`, `👀 FYI`, `📰 Marketing`, `🗑 Low Priority` once per connection; store IDs in `label_map`.
- Drafts: `users.drafts.create` with `threadId` set so the draft attaches to the conversation.

**Microsoft (Entra ID app, authorization-code flow)**
- Scopes: `Mail.ReadWrite`, `Calendars.Read`, `offline_access`, `User.Read`.
- New mail: Graph change notifications on `/me/mailFolders/inbox/messages` (with lifecycle notifications), diff via delta queries.
- Categories: create master-list categories with preset colors; classification `PATCH`es the message's `categories`.
- Drafts: `POST /messages/{id}/createReply`, then `PATCH` the body — lands in Drafts inside the thread.

**Recall.ai** — `POST /bot` with `meeting_url` + `join_at`; status + transcript webhooks; `DELETE` bot media after summarization.

**Claude API** — classification: Haiku, temperature 0, structured output `{category, confidence, needs_reply, reasoning}`. Drafting: Sonnet with `style_prompt` + relationship tone hint as system prompt, thread as user content.

## 5. Setup flow (target: under 2 minutes)

1. Landing page → "Connect Gmail" / "Connect Outlook" → provider consent screen (single click-through, incremental scopes).
2. Callback: store encrypted tokens → immediately enqueue `style-ingest`, label creation, `mailbox-sync` (backfill last ~25 inbox messages so labels appear instantly), calendar subscription.
3. One settings page (the only UI that matters post-setup): auto-join meetings on/off, summary recipients, category toggles, disconnect/delete-everything button.
4. Everything else surfaces in the native client: labels/categories in the inbox, drafts in the thread, summaries as email.

## 6. Privacy & verification posture

- **No body persistence**: message bodies/transcripts exist only in worker memory during a job; job payloads carry provider IDs, never content. Only derived artifacts (category, style stats, structured summaries) are stored.
- **No training on customer content**: LLM calls go to the Anthropic API which doesn't train on API traffic; we additionally never fine-tune shared models on user mail.
- **Encryption**: tokens envelope-encrypted (AES-256-GCM); TLS everywhere; Postgres encrypted at rest by the host.
- **Deletion**: disconnect → revoke token at provider, delete connection row and all derived data (cascade), delete Recall bots/media.
- **Marketplace track**: minimal justifiable scopes (documented per-scope in `docs/scopes.md`), privacy policy + limited-use disclosure ("Google API data used only to provide user-facing features…"), prepared for Google's restricted-scope CASA Tier 2 assessment and Microsoft publisher verification. Consent screens list exactly the scopes above with plain-language justification.

## 7. Repo layout (planned)

```
apps/web        Next.js: onboarding UI, OAuth routes, webhook endpoints, settings
apps/worker     BullMQ processors (one file per queue)
packages/core   Prisma schema, provider clients (gmail/graph/recall/claude),
                crypto, style-profile builder, classifier, drafter
docs/           scopes.md, data-handling.md (verification collateral)
```

## 8. Build order

1. Scaffold monorepo, Prisma schema, crypto, deploy pipeline (Docker + fly.toml).
2. Google OAuth + Gmail sync → classification → native labels (end-to-end for one provider).
3. Style ingest + tone-matched drafts into Gmail Drafts.
4. Microsoft parity (Graph webhooks, categories, drafts).
5. Calendar sync + Recall.ai bots + summary emails.
6. Feedback learning loop, settings page, verification docs.
