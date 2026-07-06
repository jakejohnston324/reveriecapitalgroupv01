'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

interface Settings {
  autoJoinMeetings: boolean;
  summaryRecipients: 'attendees' | 'self';
  draftReplies: boolean;
}

export function SettingsForm({ initial }: { initial: Settings }) {
  const [settings, setSettings] = useState(initial);
  const [, startTransition] = useTransition();
  const router = useRouter();

  const save = (next: Settings) => {
    setSettings(next);
    startTransition(async () => {
      await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      router.refresh();
    });
  };

  return (
    <div className="card">
      <div className="row">
        <div>
          <div className="label">Draft replies in my voice</div>
          <div className="help">Saves tone-matched drafts to your Drafts folder. Nothing is ever sent for you.</div>
        </div>
        <button
          type="button"
          className="toggle"
          data-on={settings.draftReplies}
          aria-label="Toggle draft replies"
          onClick={() => save({ ...settings, draftReplies: !settings.draftReplies })}
        />
      </div>
      <div className="row">
        <div>
          <div className="label">Join my meetings and take notes</div>
          <div className="help">A notetaker bot joins Google Meet / Teams calls on your calendar.</div>
        </div>
        <button
          type="button"
          className="toggle"
          data-on={settings.autoJoinMeetings}
          aria-label="Toggle meeting notetaker"
          onClick={() => save({ ...settings, autoJoinMeetings: !settings.autoJoinMeetings })}
        />
      </div>
      <div className="row">
        <div>
          <div className="label">Send meeting notes to</div>
          <div className="help">Who receives the summary email after each call.</div>
        </div>
        <select
          value={settings.summaryRecipients}
          onChange={(e) =>
            save({ ...settings, summaryRecipients: e.target.value as Settings['summaryRecipients'] })
          }
        >
          <option value="attendees">All attendees</option>
          <option value="self">Just me</option>
        </select>
      </div>
    </div>
  );
}
