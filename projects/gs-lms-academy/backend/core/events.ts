import { Topic } from "encore.dev/pubsub";

export interface CourseCompletedEvent {
  eventId: string;
  userId: string;
  userEmail: string;
  courseId: string;
  courseSlug: string;
  courseTitle: string;
  scorePercent: number;
  completedAt: string;
}

export interface CertificateIssuedEvent {
  eventId: string;
  certificateId: string;
  certificateCode: string;
  userId: string;
  userEmail: string;
  recipientName: string;
  courseId: string;
  courseTitle: string;
  scorePercent: number;
  issuedAt: string;
}

export const courseCompletedTopic = new Topic<CourseCompletedEvent>(
  "gs-lms-academy-course-completed",
  { deliveryGuarantee: "at-least-once" }
);

export const certificateIssuedTopic = new Topic<CertificateIssuedEvent>(
  "gs-lms-academy-certificate-issued",
  { deliveryGuarantee: "at-least-once" }
);
