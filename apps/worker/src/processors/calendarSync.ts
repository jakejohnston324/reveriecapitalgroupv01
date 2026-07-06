import type { Job } from 'bullmq';
import {
  createMailClient,
  createRecallBot,
  db,
  envOptional,
  parseSettings,
  QUEUE,
  type CalendarSyncJob,
} from '@inboxpilot/core';
import { audit } from '../audit';

const LOOKAHEAD_HOURS = 24;

export async function processCalendarSync(job: Job<CalendarSyncJob>): Promise<void> {
  const connections = job.data.connectionId
    ? await db.mailboxConnection.findMany({
        where: { id: job.data.connectionId, status: 'active' },
        include: { user: true },
      })
    : await db.mailboxConnection.findMany({
        where: { status: 'active' },
        include: { user: true },
      });

  for (const conn of connections) {
    try {
      const settings = parseSettings(conn.user.settings);
      const client = createMailClient(conn);
      const events = await client.listUpcomingEvents(LOOKAHEAD_HOURS);
      let scheduled = 0;

      for (const event of events) {
        if (!event.meetingUrl || !event.platform) continue;

        const meeting = await db.meeting.upsert({
          where: {
            connectionId_providerEventId: { connectionId: conn.id, providerEventId: event.id },
          },
          create: {
            connectionId: conn.id,
            providerEventId: event.id,
            title: event.title,
            meetingUrl: event.meetingUrl,
            platform: event.platform,
            startsAt: event.startsAt,
            endsAt: event.endsAt,
            attendees: event.attendees as object[],
          },
          update: {
            title: event.title,
            meetingUrl: event.meetingUrl,
            startsAt: event.startsAt,
            endsAt: event.endsAt,
            attendees: event.attendees as object[],
          },
        });

        const canSchedule =
          settings.autoJoinMeetings &&
          !meeting.recallBotId &&
          meeting.status === 'scheduled' &&
          event.startsAt.getTime() > Date.now() + 60_000 &&
          Boolean(envOptional('RECALL_API_KEY'));

        if (canSchedule) {
          const bot = await createRecallBot({
            meetingUrl: event.meetingUrl,
            joinAt: new Date(event.startsAt.getTime() - 60_000),
          });
          await db.meeting.update({
            where: { id: meeting.id },
            data: { recallBotId: bot.id, status: 'bot_scheduled' },
          });
          scheduled += 1;
        }
      }
      await audit(QUEUE.calendarSync, job.name, conn.id, 'ok', `${scheduled} bot(s) scheduled`);
    } catch (err) {
      await audit(QUEUE.calendarSync, job.name, conn.id, 'error', String(err));
    }
  }
}
