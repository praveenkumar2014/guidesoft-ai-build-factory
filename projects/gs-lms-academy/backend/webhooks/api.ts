import crypto from "node:crypto";
import { api, APIError, Header } from "encore.dev/api";
import { Subscription } from "encore.dev/pubsub";
import { lmsDb } from "../core/db";
import { courseCompletedTopic } from "../core/events";
import {
  getWebhookSecret,
  signWebhookPayload,
  verifyWebhookSignature
} from "../shared/security";
import { InboundCompletionWebhookSchema } from "../shared/validation";

export const receiveCompletionWebhook = api<
  {
    signature?: Header<"X-GS-Signature">;
    eventId: string;
    eventType: "course.completed" | "certificate.issued";
    userEmail: string;
    courseSlug: string;
    scorePercent: number;
    occurredAt?: string;
  },
  { accepted: boolean; eventId: string }
>(
  { method: "POST", path: "/api/webhooks/completion", expose: true },
  async (req) => {
    const rawPayload = JSON.stringify({
      eventId: req.eventId,
      eventType: req.eventType,
      userEmail: req.userEmail,
      courseSlug: req.courseSlug,
      scorePercent: req.scorePercent,
      occurredAt: req.occurredAt
    });

    const verification = verifyWebhookSignature(
      rawPayload,
      req.signature,
      getWebhookSecret()
    );
    if (!verification.valid) {
      throw APIError.unauthenticated(verification.reason ?? "Invalid webhook signature");
    }

    const parsed = InboundCompletionWebhookSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid webhook payload");
    }

    const now = new Date().toISOString();
    await lmsDb.exec`
      INSERT INTO webhook_deliveries (
        id, event_id, event_type, direction, endpoint_url, payload_json, signature, status_code, verified, created_at
      ) VALUES (
        ${crypto.randomUUID()}, ${parsed.data.eventId}, ${parsed.data.eventType},
        'inbound', '/api/webhooks/completion', ${rawPayload}, ${req.signature ?? ""}, 202, 1, ${now}
      )
    `;

    return { accepted: true, eventId: parsed.data.eventId };
  }
);

export const courseCompletedSubscriber = new Subscription(
  courseCompletedTopic,
  "gs-lms-academy-webhook-relay",
  {
    handler: async (event) => {
      const payload = JSON.stringify(event);
      const signed = signWebhookPayload(payload, getWebhookSecret());
      const now = new Date().toISOString();
      await lmsDb.exec`
        INSERT INTO webhook_deliveries (
          id, event_id, event_type, direction, endpoint_url, payload_json, signature, status_code, verified, created_at
        ) VALUES (
          ${crypto.randomUUID()}, ${event.eventId}, 'course.completed',
          'outbound', 'pubsub://gs-lms-academy-course-completed', ${payload}, ${signed.header}, 200, 1, ${now}
        )
      `;
    }
  }
);
