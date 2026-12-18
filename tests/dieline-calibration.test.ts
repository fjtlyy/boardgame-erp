import assert from 'node:assert/strict'
import { test } from 'vitest'

import {
  applyCalibrationToAllTemplates,
  applyCalibrationToParams,
  BUILTIN_CALIBRATION_PROFILE,
  calibrationProfileWarnings,
  captureCurrentTemplateCalibration,
  exportCalibrationProfileJson,
  importCalibrationProfileJson,
  parseCalibrationProfiles,
  type DielineCalibrationProfile,
} from '../src/lib/dieline/calibration'
import { DEFAULT_TEMPLATE_PARAMS } from '../src/lib/dieline/presets'

const profile: DielineCalibrationProfile = {
  ...BUILTIN_CALIBRATION_PROFILE,
  id: 'factory-a',
  name: '工厂 A',
  status: 'factory_confirmed',
  factoryName: 'Factory A',
  confirmedBy: 'Tester',
  confirmedAt: '2026-12-18',
  values: { glueFlapMm: 18, clearanceMm: 2, bleedMm: 4 },
  templateOverrides: { rigid: { clearanceMm: 1 } },
}

test('calibration applies global and template-specific values only to compatible params', () => {
  const tuck = applyCalibrationToParams(profile, 'tuck_end', DEFAULT_TEMPLATE_PARAMS.tuck_end)
  assert.equal(tuck.params.glueFlapMm, 18)
  assert.ok(tuck.appliedKeys.includes('glueFlapMm'))
  assert.ok(tuck.skippedKeys.includes('clearanceMm'))

  const rigid = applyCalibrationToParams(profile, 'rigid', DEFAULT_TEMPLATE_PARAMS.rigid)
  assert.equal(rigid.params.clearanceMm, 1)
})

test('calibration applies across catalog and captures current template values', () => {
  const all = applyCalibrationToAllTemplates(profile, DEFAULT_TEMPLATE_PARAMS)
  assert.ok(all.changedTemplateCount > 5)
  assert.ok(all.appliedParameterCount > all.changedTemplateCount)

  const captured = captureCurrentTemplateCalibration(
    profile,
    'tuck_end',
    { ...DEFAULT_TEMPLATE_PARAMS.tuck_end, glueFlapMm: 21, tongueMm: 30 },
    '2026-12-18T00:00:00.000Z',
  )
  assert.equal(captured.templateOverrides.tuck_end?.glueFlapMm, 21)
  assert.equal(captured.templateOverrides.tuck_end?.tongueMm, 30)
})

test('calibration profile import/export validates and sanitizes values', () => {
  const exported = exportCalibrationProfileJson(profile)
  const imported = importCalibrationProfileJson(exported)
  assert.equal(imported.ok, true)
  if (imported.ok) assert.equal(imported.profile.factoryName, 'Factory A')

  const parsed = parseCalibrationProfiles(
    JSON.stringify([
      {
        ...profile,
        values: { glueFlapMm: 999, unknownMm: 3 },
        templateOverrides: { unknown: { glueFlapMm: 10 } },
      },
    ]),
  )
  assert.equal(parsed[0]?.values.glueFlapMm, 80)
  assert.equal(Object.hasOwn(parsed[0]?.templateOverrides ?? {}, 'unknown'), false)
})

test('calibration warnings distinguish preview and incomplete confirmation records', () => {
  assert.match(calibrationProfileWarnings(BUILTIN_CALIBRATION_PROFILE)[0] ?? '', /报价预览/)
  assert.deepEqual(calibrationProfileWarnings(profile), [])
  assert.ok(
    calibrationProfileWarnings({ ...profile, factoryName: '', confirmedBy: '' }).length >= 2,
  )
})
