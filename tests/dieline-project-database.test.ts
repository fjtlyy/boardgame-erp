import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'vitest'

import {
  changedProjects,
  mergeDatabaseProjects,
  validateDielineProject,
  type DielineProject,
} from '../src/lib/dieline/projects'

const local: DielineProject = {
  schemaVersion: 1,
  id: 'project-a',
  name: '本地项目',
  notes: '',
  components: [
    {
      id: 'box',
      name: '外盒',
      gameName: '游戏 A',
      templateId: 'tuck_end',
      params: { lengthMm: 120 },
      quantity: 1000,
      notes: '',
      updatedAt: '2026-12-18',
    },
  ],
  createdAt: '2026-12-18',
  updatedAt: '2026-12-18',
}

test('database projects win on merge and local-only projects remain uploadable', () => {
  const database = { ...local, name: '数据库项目', dbRevision: 3 }
  const localOnly = { ...local, id: 'project-b', name: '仅本地' }
  const merged = mergeDatabaseProjects([local, localOnly], [database])
  assert.deepEqual(
    merged.map((project) => [project.id, project.name, project.dbRevision]),
    [
      ['project-a', '数据库项目', 3],
      ['project-b', '仅本地', undefined],
    ],
  )
})

test('changed project detection ignores database metadata only', () => {
  assert.equal(changedProjects([local], [{ ...local, dbRevision: 2 }]).length, 0)
  assert.equal(changedProjects([local], [{ ...local, name: '改名' }]).length, 1)
  assert.equal(changedProjects([], [local]).length, 1)
})

test('project validation sanitizes params and rejects unknown templates', () => {
  const valid = validateDielineProject(local)
  assert.equal(valid?.components[0]?.templateId, 'tuck_end')
  assert.equal(
    validateDielineProject({
      ...local,
      components: [{ ...local.components[0], templateId: 'unknown' }],
    }),
    null,
  )
})

test('migration 0041 stores projects, components and audit with optimistic revision', () => {
  const sql = readFileSync('db/migrations/0041_dieline_projects.sql', 'utf8')
  assert.match(sql, /CREATE TABLE IF NOT EXISTS erp\.dieline_projects/)
  assert.match(sql, /CREATE TABLE IF NOT EXISTS erp\.dieline_project_components/)
  assert.match(sql, /CREATE TABLE IF NOT EXISTS erp\.dieline_project_audit/)
  assert.match(sql, /revision\s+integer NOT NULL DEFAULT 1/)
  assert.match(sql, /UNIQUE \(project_id, client_id\)/)
})

test('project API requires login for save and admin for delete', () => {
  const route = readFileSync('src/app/api/dieline-projects/route.ts', 'utf8')
  assert.match(route, /export async function POST[\s\S]*getCurrentUser\(\)/)
  assert.match(route, /export async function DELETE[\s\S]*getAdminUser\(\)/)
  assert.match(route, /DielineProjectConflictError[\s\S]*status: 409/)
})
