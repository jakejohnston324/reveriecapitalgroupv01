import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'InboxPilot — AI email & meeting assistant',
  description:
    'Categorizes your inbox, drafts replies in your voice, and takes your meeting notes — inside Gmail and Outlook.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
