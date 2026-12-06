-- Run on PG_HOST as a superuser (e.g. postgres). Idempotent.
--
--   sudo -u postgres psql \
--     -v erp_password="'CHANGE_ME_STRONG'" \
--     -v db=postgres \
--     -f deploy/pg-setup.sql
--
-- After this, also append a host-line to pg_hba.conf so the LAN APP_HOST
-- can authenticate (see deploy/pg-hba.example.snippet) and reload PG.

\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app') THEN
    EXECUTE format('CREATE ROLE erp_app LOGIN PASSWORD %L', :'erp_password');
  ELSE
    EXECUTE format('ALTER ROLE erp_app WITH LOGIN PASSWORD %L', :'erp_password');
  END IF;
END $$;

GRANT ALL PRIVILEGES ON DATABASE :"db" TO erp_app;

-- 让 erp_app 也能在 erp schema 上自由建对象（迁移会 CREATE SCHEMA erp）。
-- 如果首次安装、erp schema 还没创建，下一行会 NOTICE 跳过；后续 db:migrate 创建后再跑一次。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'erp') THEN
    EXECUTE 'GRANT ALL ON SCHEMA erp TO erp_app';
    EXECUTE 'GRANT ALL ON ALL TABLES IN SCHEMA erp TO erp_app';
    EXECUTE 'GRANT ALL ON ALL SEQUENCES IN SCHEMA erp TO erp_app';
    EXECUTE 'GRANT ALL ON ALL FUNCTIONS IN SCHEMA erp TO erp_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA erp GRANT ALL ON TABLES TO erp_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA erp GRANT ALL ON SEQUENCES TO erp_app';
  ELSE
    RAISE NOTICE 'schema erp not present yet; rerun pg-setup.sql after pnpm db:migrate';
  END IF;
END $$;
