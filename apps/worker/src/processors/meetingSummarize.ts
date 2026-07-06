import type { Job } from 'bullmq';
import {
  createMailClient,
  db,
  deleteRecallBot,
  getRecallTranscript,
  parseSettings,
  renderSummaryEmail,
  summarizeTranscript,
  QUEUE,
  type MeetingSummarizeJob,
} from '@inboxpilot/core';
import { audit } from '../audit';

const MIN_TRANSCRIPT_CHARS = 200;

export async function processMeetingSummarize(job: Job<MeetingSummarizeJob>): Promise<void> {
  const meeting = await db.meeting.findUnique({
    where: { recallBotId: job.data.recallBotId },
    include: { connection: { include: { user: true } }, summary: true },
  });
  if (!meeting || meeting.summary) return;

  const transcript = await getRecallTranscript(job.data.recallBotId);
  if (transcript.length < MIN_TRANSCRIPT_CHARS) {
    await db.meeting.update({ where: { id: meeting.id }, data: { status: 'failed' } });
    await deleteRecallBot(job.data.recallBotId);
    await audit(QUEUE.meetingSummarize, job.name, meeting.id, 'skipped', 'transcript too short');
    return;
  }

  const attendees = (meeting.attendees as { email: string; name?: string }[]) ?? [];
  const summary = await summarizeTranscript({
    transcript,
    title: meeting.title,
    attendees: attendees.map((a) => a.name ?? a.email),
  });

  const settings = parseSettings(meeting.connection.user.settings);
  const self = meeting.connection.providerAccountEmail;
  const recipients =
    settings.summaryRecipients === 'attendees' && attendees.length
      ? [...new Set([self, ...attendees.map((a) => a.email)])]
      : [self];

  const { subject, html } = renderSummaryEmail({
    title: meeting.title,
    startsAt: meeting.startsAt,
    summary,
  });
  const client = createMailClient(meeting.connection);
  await client.sendEmail(recipients, subject, html);

  await db.meetingSummary.create({
    data: {
      meetingId: meeting.id,
      summary: summary as unknown as object,
      deliveredTo: recipients,
      deliveredAt: new Date(),
    },
  });
  await db.meeting.update({ where: { id: meeting.id }, data: { status: 'summarized' } });

  // Transcript and recording are purged from Recall once notes are delivered.
  await deleteRecallBot(job.data.recallBotId);
  await audit(QUEUE.meetingSummarize, job.name, meeting.id, 'ok', `sent to ${recipients.length}`);
}
