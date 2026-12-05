import { SQLDatabase } from "encore.dev/storage/sqldb";

export const db = new SQLDatabase("gs_gs_talent_ats", {
  migrations: "./migrations",
});
