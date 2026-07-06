'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function DisconnectButton({ connectionId }: { connectionId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const disconnect = async () => {
    if (!confirm('Disconnect this mailbox? All derived data (style profile, sender history, classifications) will be deleted.')) {
      return;
    }
    setBusy(true);
    await fetch(`/api/connections/${connectionId}/disconnect`, { method: 'POST' });
    router.refresh();
  };

  return (
    <button type="button" className="btn danger" onClick={disconnect} disabled={busy}>
      {busy ? 'Removing…' : 'Disconnect'}
    </button>
  );
}
