/** Sending what is queued to ntfy and Home Assistant, retrying for a while when it fails. */
import { and, asc, eq, lte } from 'drizzle-orm';
import type { createSecretBox } from '../crypto/secret-box.js';
import type { Db } from '../db/client.js';
import { notificationChannels, notificationDeliveries, notifications } from '../db/schema.js';

export type ChannelType = 'ntfy' | 'home_assistant';

export interface ChannelConfig {
  serverUrl: string;
  /** ntfy */
  topic?: string;
  token?: string;
  /** Home Assistant */
  webhookId?: string;
}

export interface Message {
  event: string;
  title: string;
  body: string;
  /** The full address of the screen that shows it. */
  url: string;
}

type SecretBox = ReturnType<typeof createSecretBox>;

export const sealConfig = (box: SecretBox, config: ChannelConfig): Buffer =>
  box.seal(Buffer.from(JSON.stringify(config)));
export const openConfig = (box: SecretBox, sealed: Buffer): ChannelConfig =>
  JSON.parse(box.open(sealed).toString()) as ChannelConfig;

const TIMEOUT_MS = 10_000;
/** Minutes to wait after each failure; one more failure than this gives up. */
const RETRY_AFTER = [1, 5, 30, 120];
const BATCH = 20;

/** Delivers one message. The error says what went wrong without repeating any address. */
export async function push(type: ChannelType, config: ChannelConfig, message: Message) {
  const { event, title, body, url } = message;
  const request =
    type === 'ntfy'
      ? {
          // ntfy's JSON form, so that any characters may be in the title.
          to: config.serverUrl,
          token: config.token,
          body: { topic: config.topic, title, message: body || title, click: url },
        }
      : {
          to: `${config.serverUrl}/api/webhook/${config.webhookId}`,
          token: undefined,
          body: { event, title, message: body || title, url },
        };
  let res: Response;
  try {
    res = await fetch(request.to, {
      method: 'POST',
      // A redirect must not carry the token somewhere else.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        'content-type': 'application/json',
        ...(request.token ? { authorization: `Bearer ${request.token}` } : {}),
      },
      body: JSON.stringify(request.body),
    });
  } catch {
    throw new Error('Could not connect');
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export async function sendPending(db: Db, box: SecretBox, baseUrl: string, now = new Date()) {
  const due = await db
    .select({
      delivery: notificationDeliveries,
      notification: notifications,
      channel: notificationChannels,
    })
    .from(notificationDeliveries)
    .innerJoin(notifications, eq(notifications.id, notificationDeliveries.notificationId))
    .innerJoin(notificationChannels, eq(notificationChannels.id, notificationDeliveries.channelId))
    .where(
      and(
        eq(notificationDeliveries.status, 'pending'),
        lte(notificationDeliveries.nextAttemptAt, now),
      ),
    )
    .orderBy(asc(notificationDeliveries.id))
    .limit(BATCH);

  let sent = 0;
  let failed = 0;
  for (const { delivery, notification, channel } of due) {
    const update = (values: Partial<typeof notificationDeliveries.$inferInsert>) =>
      db
        .update(notificationDeliveries)
        .set(values)
        .where(eq(notificationDeliveries.id, delivery.id));
    if (!channel.enabled || channel.removedAt) {
      await update({ status: 'failed', lastError: 'Channel switched off' });
      continue;
    }
    const attempts = delivery.attempts + 1;
    try {
      await push(channel.type as ChannelType, openConfig(box, channel.configEnc), {
        event: notification.event,
        title: notification.title,
        body: notification.body,
        url: new URL(notification.link, baseUrl).href,
      });
      await update({ status: 'sent', attempts, lastError: null, sentAt: now });
      sent += 1;
    } catch (err) {
      const wait = RETRY_AFTER[attempts - 1];
      await update({
        status: wait === undefined ? 'failed' : 'pending',
        attempts,
        lastError: err instanceof Error ? err.message : String(err),
        nextAttemptAt: new Date(now.getTime() + (wait ?? 0) * 60_000),
      });
      failed += 1;
    }
  }
  return { sent, failed };
}
