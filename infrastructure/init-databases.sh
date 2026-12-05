#!/usr/bin/env bash
set -euo pipefail

# Provisions an isolated PostgreSQL database and dedicated role per project.
# Usage inside container or via psql:
#   ./init-databases.sh <db_name> <role_name> <role_password>

provision_project_db() {
  local db_name="$1"
  local role_name="$2"
  local role_pass="$3"

  psql -v ON_ERROR_STOP=1 --username "${POSTGRES_USER:-gs_factory_admin}" --dbname "postgres" <<-EOSQL
    DO \$\$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '${role_name}') THEN
        CREATE ROLE "${role_name}" WITH LOGIN PASSWORD '${role_pass}';
      END IF;
    END
    \$\$;
    SELECT 'CREATE DATABASE "${db_name}" OWNER "${role_name}"'
    WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${db_name}')\gexec
    REVOKE ALL ON DATABASE "${db_name}" FROM PUBLIC;
    GRANT ALL PRIVILEGES ON DATABASE "${db_name}" TO "${role_name}";
EOSQL
}

if [[ "${#}" -eq 3 ]]; then
  provision_project_db "$1" "$2" "$3"
else
  echo "Factory registry database ready. Call with <db_name> <role_name> <role_password> to isolate a project DB."
fi
