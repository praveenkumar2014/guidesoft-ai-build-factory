import { api } from "encore.dev/api";
import { SQLDatabase } from "encore.dev/storage/sqldb";
import { Topic } from "encore.dev/pubsub";

export const RegistryDB = new SQLDatabase("registry", {
  migrations: "./migrations"
});

export interface ProjectCreatedEvent {
  slug: string;
  gitBranch: string;
  dbName: string;
}

export const ProjectCreatedTopic = new Topic<ProjectCreatedEvent>("project-created", {
  deliveryGuarantee: "at-least-once"
});

export const health = api(
  { expose: true, method: "GET", path: "/api/encore/health" },
  async (): Promise<{ ok: boolean; service: string }> => ({
    ok: true,
    service: "guidesoft-ai-build-factory"
  })
);
