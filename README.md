# InboxPilot

AI email & meeting assistant for Gmail and Outlook. Connect an inbox and,
within about two minutes:

- **Every incoming email is categorized** (⚡ To Respond / 📋 Action Needed /
  👀 FYI / 📰 Marketing / 🗑 Low Priority) with labels applied **in your native
  inbox**. Newsletters and no-reply senders are demoted automatically, and the
  classifier learns from any label you move.
- **Emails that need a reply get a draft written in your voice**, learned from
  your sent mail, with tone adjusted per recipient (casual to colleagues,
  formal to clients/investors). Drafts land in your Drafts folder — nothing is
  ever auto-sent.
- **A notetaker joins your Google Meet / Teams calls** (via Recall.ai),
  transcribes them, and emails attendees a structured summary: decisions,
  action items with owners, follow-ups. The transcript is deleted afterwards.

There is no app to learn. Results appear in the Gmail/Outlook you already use;
the web UI is only for connecting accounts and three settings.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the system design and
[docs/scopes.md](./docs/scopes.md) / [docs/data-handling.md](./docs/data-handling.md)
for the privacy & marketplace-verification posture.

## Layout

```
apps/web        Next.js: onboarding UI, OAuth routes, webhook endpoints, settings
apps/worker     BullMQ processors (classification, drafting, style ingest,
                calendar sync, meeting summaries, feedback learning, maintenance)
packages/core   Prisma schema + provider clients (Gmail/Graph/Recall/Anthropic),
                crypto, classifier, style builder, drafter, summarizer
docs/           Scope justification & data-handling docs for verification
```

## Local development

Prereqs: Node 20+, pnpm 9+, Docker (for Postgres/Redis).

```bash
docker compose -f docker-compose.dev.yml up -d
cp .env.example .env               # fill in the values (see below)
pnpm install
pnpm db:generate
pnpm --filter @inboxpilot/core db:push    # or db:migrate against a real DB
pnpm dev                           # next dev on :3000 + worker
```

Minimum env to run end-to-end locally: `DATABASE_URL`, `REDIS_URL`,
`MASTER_KEY`, `SESSION_SECRET`, `ANTHROPIC_API_KEY`, plus one OAuth app
(`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` or `MS_CLIENT_ID`/`MS_CLIENT_SECRET`).
Without Pub/Sub configured, Gmail falls back to 5-minute polling; Graph push
needs a public `APP_URL` (use a tunnel like `cloudflared`/`ngrok` locally).
`RECALL_API_KEY` is only needed for meeting notes.

### Provider setup

**Google** (Cloud Console):
1. Create an OAuth web client; add redirect URI `{APP_URL}/api/auth/google/callback`.
2. Enable the Gmail API and Google Calendar API.
3. (Recommended) Create a Pub/Sub topic, grant
   `gmail-api-push@system.gserviceaccount.com` the Publisher role, add a push
   subscription to `{APP_URL}/api/webhooks/gmail?token={GOOGLE_PUBSUB_TOKEN}`,
   and set `GOOGLE_PUBSUB_TOPIC`.

**Microsoft** (Entra ID):
1. Register a multi-tenant app; add redirect URI `{APP_URL}/api/auth/microsoft/callback`.
2. Add delegated permissions: `Mail.ReadWrite`, `Mail.Send`, `Calendars.Read`,
   `offline_access`, `User.Read`.
3. Graph change notifications require `APP_URL` to be publicly reachable.

**Recall.ai**: create an API key, then configure a webhook to
`{APP_URL}/api/webhooks/recall?token={RECALL_WEBHOOK_SECRET}`.

## Deploy (Fly.io)

```bash
fly launch --no-deploy          # uses fly.toml (web + worker process groups)
fly postgres create && fly redis create   # or bring your own
fly secrets set DATABASE_URL=... REDIS_URL=... MASTER_KEY=... SESSION_SECRET=... \
  ANTHROPIC_API_KEY=... GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... \
  MS_CLIENT_ID=... MS_CLIENT_SECRET=... GRAPH_CLIENT_STATE=... \
  RECALL_API_KEY=... RECALL_WEBHOOK_SECRET=... APP_URL=https://your-app.fly.dev
fly deploy                      # release_command runs prisma migrate deploy
```

Any Docker host works the same way: one image, two commands
(`pnpm --filter web start`, `pnpm --filter worker start`).

## How the pipeline fits together

```
Gmail Pub/Sub ─┐
Graph webhook ─┼─> /api/webhooks/* ──> mailbox-sync ──> classify-email ──> label applied
5-min poll ────┘        (ack fast)      (delta/history)   (heuristics → Haiku)     │
                                                          needs reply? ──> draft-reply
                                                                            (style profile + Sonnet
                                                                             → provider Drafts folder)
calendar scan (15 min) ──> Recall bot scheduled ──> call ends ──> meeting-summarize
                                                                   (transcript → Sonnet → email
                                                                    to attendees, transcript purged)
feedback poll (6 h) ──> user re-labeled? ──> correction stored → future classifications
```
