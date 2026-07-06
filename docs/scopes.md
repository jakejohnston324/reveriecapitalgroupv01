# OAuth Scope Justification

This document exists for Google restricted-scope verification (CASA) and
Microsoft publisher verification. Every scope we request maps to a specific
user-facing feature; we request nothing beyond the minimum set.

## Google (Gmail + Calendar)

| Scope | Why we need it | What we do NOT do with it |
|---|---|---|
| `openid`, `email`, `profile` | Identify the account being connected and address the user by name in drafts. | No contact syncing, no profile mining. |
| `https://www.googleapis.com/auth/gmail.modify` | (1) Read new inbox messages to classify them. (2) Create and apply our five category labels so priorities are visible in the native inbox. (3) Save reply drafts into the Drafts folder. (4) Read a sample of sent mail once, at connect time, to build the user's writing-style profile. (5) Send the meeting-notes email from the user's own mailbox. | We never permanently delete mail (`gmail.modify` cannot), never auto-send replies, never store message bodies, and never read mail outside inbox classification / sent-mail style sampling / explicit thread context for a draft. We deliberately do not request `https://mail.google.com/`. |
| `https://www.googleapis.com/auth/calendar.events.readonly` | Detect upcoming Google Meet / Teams meetings so the notetaker bot can join, and read the attendee list to deliver notes. | We never create, modify, or delete calendar events. |

## Microsoft Graph (Outlook + Calendar)

| Scope | Why we need it | What we do NOT do with it |
|---|---|---|
| `openid`, `email`, `profile`, `User.Read` | Identify the connected account. | — |
| `offline_access` | Refresh tokens so classification keeps working without re-login. | — |
| `Mail.ReadWrite` | Read new inbox messages to classify them; create/apply Outlook categories; save reply drafts; read a one-time sample of Sent Items for the style profile. | Never auto-send from this scope; never store bodies; no folder reorganization or deletion. |
| `Mail.Send` | Send the post-meeting notes email from the user's own mailbox to attendees. | Never used for replies — reply drafts are saved, not sent. |
| `Calendars.Read` | Detect upcoming Teams/Meet meetings and their attendees for the notetaker. | We never write to the calendar. |

## Data handling summary (both providers)

- Message bodies and meeting transcripts are processed **in memory** during a
  job and discarded. The database stores only metadata (message id, sender,
  timestamps), derived signals (category, confidence, style statistics), and
  the structured meeting summary.
- Google API data and Microsoft Graph data are used **only** to provide
  user-facing features of InboxPilot, are never sold, never used for
  advertising, and never used to train shared or third-party AI models. LLM
  processing goes to the Anthropic API, which does not train on API traffic.
- Disconnecting a mailbox revokes tokens where the provider supports it,
  deletes our stored (encrypted) tokens, and cascades deletion of all derived
  data.

See [data-handling.md](./data-handling.md) for the full data inventory.
