import { describe, it, expect } from 'vitest'
import { isTargetLocation } from '../targetLocation'

describe('isTargetLocation', () => {
  it.each([
    'Berlin, Germany',
    'Munich, Bavaria, Germany',
    'Remote, Germany',
    'Remote (DE)',
    'Deutschland',
    'Abstatt, de',
    'Berlin (Remote)',
    'Hamburg',
    'Luxembourg',
    'Luxembourg, Luxembourg',
    'Luxembourg City',
    'Luxemburg',
    'Esch-sur-Alzette, LU',
    'Bernau',
    'Linz am Rhein',
    'Frankfurt am Main (Remote)',
    'Ludwigshafen am Rhein (Remote)',
    'Freiburg im Breisgau, Remote',
    'Fürth',
  ])('accepts %s', (loc) => {
    expect(isTargetLocation(loc)).toBe(true)
  })

  it.each([
    'Zürich',
    'Zurich',
    'Wien',
    'Vienna',
    'Bern',
    'Remote',
    '',
    '   ',
    'Remote, US',
    'Paris, France',
    'Paris',
    'Zürich, Switzerland',
    'Braga, pt',
    'Remote, EMEA',
    'Amsterdam',
    'European Union',
    'Europe',
    // seen in a live 24h scan
    'UK',
    'Linnworks-UK',
    'Oxford',
    'Remote - US',
  ])('rejects %s', (loc) => {
    expect(isTargetLocation(loc)).toBe(false)
  })
})
