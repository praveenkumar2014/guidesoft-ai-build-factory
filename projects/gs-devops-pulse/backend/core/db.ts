import { SQLDatabase } from "encore.dev/storage/sqldb";

export const pulseDb = new SQLDatabase("gs_gs_devops_pulse", {
  migrations: "./migrations"
});
