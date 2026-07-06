import { CATEGORIES, db, parseSettings, type EmailCategory, type User } from '@inboxpilot/core';
import { getSessionUser } from '@/lib/session';
import { SettingsForm } from '@/components/SettingsForm';
import { DisconnectButton } from '@/components/DisconnectButton';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const user = await getSessionUser();
  return (
    <main className="shell">
      <div className="brand">
        <h1>InboxPilot</h1>
        <span className="tag">your inbox, on autopilot</span>
      </div>
      {user ? <Dashboard user={user} /> : <Landing />}
    </main>
  );
}

function Landing() {
  return (
    <>
      <div className="hero">
        <h2>Connect your inbox.<br />Everything else is automatic.</h2>
        <p>
          InboxPilot categorizes every incoming email, drafts replies in your own voice, and takes
          notes in your meetings — all inside the Gmail or Outlook you already use.
        </p>
        <div className="connect-row">
          <a className="btn primary" href="/api/auth/google">Connect Gmail</a>
          <a className="btn" href="/api/auth/microsoft">Connect Outlook</a>
        </div>
      </div>
      <div className="features">
        <div className="card">
          <strong>⚡ A prioritized inbox</strong>
          <p>
            Every email is labeled To Respond, Action Needed, FYI, Marketing, or Low Priority —
            visible directly in your inbox. Newsletters and no-reply noise get demoted automatically.
          </p>
        </div>
        <div className="card">
          <strong>✍️ Drafts in your voice</strong>
          <p>
            We learn how you write from your sent mail — greetings, sign-offs, formality — and leave
            a ready-to-edit draft on every email that needs a reply. Nothing is ever auto-sent.
          </p>
        </div>
        <div className="card">
          <strong>📝 Meeting notes, handled</strong>
          <p>
            A notetaker joins your Google Meet and Teams calls, then emails attendees the decisions,
            action items, and follow-ups. The transcript is deleted after.
          </p>
        </div>
        <div className="card">
          <strong>🔒 Private by design</strong>
          <p>
            Email bodies are processed in memory and never stored. Your content is never used to
            train shared models. Disconnect deletes everything, instantly.
          </p>
        </div>
      </div>
    </>
  );
}

async function Dashboard({ user }: { user: User }) {
  const connections = await db.mailboxConnection.findMany({
    where: { userId: user.id, status: { not: 'disconnected' } },
    include: { styleProfile: true },
    orderBy: { createdAt: 'asc' },
  });
  const connIds = connections.map((c) => c.id);
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);

  const [counts, draftCount, meetings] = await Promise.all([
    db.emailEvent.groupBy({
      by: ['category'],
      where: { connectionId: { in: connIds }, classifiedAt: { gte: weekAgo } },
      _count: { _all: true },
    }),
    db.emailEvent.count({
      where: { connectionId: { in: connIds }, draftCreated: true, classifiedAt: { gte: weekAgo } },
    }),
    db.meeting.findMany({
      where: { connectionId: { in: connIds } },
      orderBy: { startsAt: 'desc' },
      take: 5,
      include: { summary: true },
    }),
  ]);
  const countFor = (cat: EmailCategory) =>
    counts.find((c) => c.category === cat)?._count._all ?? 0;

  const hasGoogle = connections.some((c) => c.provider === 'google');
  const hasMicrosoft = connections.some((c) => c.provider === 'microsoft');

  return (
    <>
      {connections.length === 0 ? (
        <div className="hero">
          <h2>Connect an inbox to get started</h2>
          <div className="connect-row">
            <a className="btn primary" href="/api/auth/google">Connect Gmail</a>
            <a className="btn" href="/api/auth/microsoft">Connect Outlook</a>
          </div>
        </div>
      ) : (
        <p className="notice">
          You&apos;re all set — results show up in your inbox, not here. Look for the{' '}
          <strong>⚡ To Respond</strong> label on new mail and tone-matched replies in your Drafts
          folder. Re-label anything we got wrong and we&apos;ll learn from it.
        </p>
      )}

      {connections.length > 0 && (
        <>
          <section>
            <h2>Last 7 days</h2>
            <div className="grid">
              {(Object.keys(CATEGORIES) as EmailCategory[]).map((key) => (
                <div className="card" key={key}>
                  <div className="stat">{countFor(key)}</div>
                  <div className="stat-label">{CATEGORIES[key].label}</div>
                </div>
              ))}
              <div className="card">
                <div className="stat">{draftCount}</div>
                <div className="stat-label">✍️ Drafts written</div>
              </div>
            </div>
          </section>

          <section>
            <h2>Connected mailboxes</h2>
            <div className="card">
              {connections.map((conn) => (
                <div className="conn" key={conn.id}>
                  <div>
                    <div className="email">{conn.providerAccountEmail}</div>
                    <div className="muted" style={{ fontSize: 13 }}>
                      {conn.provider === 'google' ? 'Gmail + Google Calendar' : 'Outlook + Microsoft Calendar'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    {conn.status === 'reauth_required' ? (
                      <>
                        <span className="pill warn">Reconnect needed</span>
                        <a className="btn" href={`/api/auth/${conn.provider === 'google' ? 'google' : 'microsoft'}`}>
                          Reconnect
                        </a>
                      </>
                    ) : conn.styleProfile ? (
                      <span className="pill ok">Active · voice learned from {conn.styleProfile.sampleCount} emails</span>
                    ) : (
                      <span className="pill muted">Learning your writing style…</span>
                    )}
                    <DisconnectButton connectionId={conn.id} />
                  </div>
                </div>
              ))}
              {(!hasGoogle || !hasMicrosoft) && (
                <div className="conn">
                  <span className="muted">Add another inbox</span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {!hasGoogle && <a className="btn" href="/api/auth/google">Connect Gmail</a>}
                    {!hasMicrosoft && <a className="btn" href="/api/auth/microsoft">Connect Outlook</a>}
                  </div>
                </div>
              )}
            </div>
          </section>

          <section>
            <h2>Settings</h2>
            <SettingsForm initial={parseSettings(user.settings)} />
          </section>

          {meetings.length > 0 && (
            <section>
              <h2>Recent meetings</h2>
              <div className="card">
                {meetings.map((m) => (
                  <div className="meeting-row" key={m.id}>
                    <div>
                      <div>{m.title}</div>
                      <div className="muted">{m.startsAt.toUTCString().slice(0, 22)} UTC</div>
                    </div>
                    <span
                      className={`pill ${m.status === 'summarized' ? 'ok' : m.status === 'failed' ? 'warn' : 'muted'}`}
                    >
                      {m.status === 'summarized'
                        ? 'Notes sent'
                        : m.status === 'bot_scheduled'
                          ? 'Notetaker scheduled'
                          : m.status}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      <div className="footnote">
        Signed in as {user.email} · <a href="/api/logout" style={{ color: 'inherit' }}>Sign out</a>
        <br />
        Email bodies are processed in memory only and never stored. Your content never trains shared
        models. Disconnecting a mailbox deletes all derived data.
      </div>
    </>
  );
}
