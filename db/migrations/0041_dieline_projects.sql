-- =============================================================================
--  0041 · 刀线项目存入 ERP 数据库
--  项目与部件分表保存；部件按游戏/部件独立记录，不混放。
--  revision 用于乐观锁，避免多人同时编辑时静默覆盖。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.dieline_projects (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id      text NOT NULL UNIQUE CHECK (char_length(btrim(client_id)) BETWEEN 1 AND 100),
  name           text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  notes          text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 1000),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  revision       integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by     uuid REFERENCES erp.users(id) ON DELETE SET NULL,
  updated_by     uuid REFERENCES erp.users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dieline_projects_updated
  ON erp.dieline_projects (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_dieline_projects_name
  ON erp.dieline_projects (name);

CREATE TABLE IF NOT EXISTS erp.dieline_project_components (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES erp.dieline_projects(id) ON DELETE CASCADE,
  client_id   text NOT NULL CHECK (char_length(btrim(client_id)) BETWEEN 1 AND 100),
  sort_order  integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  name        text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  game_name   text NOT NULL DEFAULT '' CHECK (char_length(game_name) <= 100),
  template_id text NOT NULL CHECK (char_length(template_id) BETWEEN 1 AND 60),
  params      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(params) = 'object'),
  material_id text CHECK (material_id IS NULL OR char_length(material_id) BETWEEN 1 AND 100),
  quantity    integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 100000),
  notes       text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 500),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_dieline_project_components_project
  ON erp.dieline_project_components (project_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_dieline_project_components_game
  ON erp.dieline_project_components (game_name, template_id);

CREATE TABLE IF NOT EXISTS erp.dieline_project_audit (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid REFERENCES erp.dieline_projects(id) ON DELETE SET NULL,
  client_id  text NOT NULL,
  action     text NOT NULL CHECK (action IN ('create', 'update', 'delete')),
  revision   integer,
  actor_id   uuid REFERENCES erp.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dieline_project_audit_project
  ON erp.dieline_project_audit (client_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_dieline_projects_updated_at ON erp.dieline_projects;
CREATE TRIGGER trg_dieline_projects_updated_at
  BEFORE UPDATE ON erp.dieline_projects
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

DROP TRIGGER IF EXISTS trg_dieline_project_components_updated_at
  ON erp.dieline_project_components;
CREATE TRIGGER trg_dieline_project_components_updated_at
  BEFORE UPDATE ON erp.dieline_project_components
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();
