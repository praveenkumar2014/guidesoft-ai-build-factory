import { SQLDatabase } from "encore.dev/storage/sqldb";

export const lmsDb = new SQLDatabase("gs_gs_lms_academy", {
  migrations: "./migrations"
});
