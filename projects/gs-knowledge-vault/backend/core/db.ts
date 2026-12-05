import { SQLDatabase } from "encore.dev/storage/sqldb";

export const vaultDb = new SQLDatabase("gs_gs_knowledge_vault", {
  migrations: "./migrations"
});
