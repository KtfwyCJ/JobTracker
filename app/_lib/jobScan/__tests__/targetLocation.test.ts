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
    // a trailing country name missing from the shared synonyms (SmartRecruiters feeds)
    'Kaunas, Lithuania',
    'Vilnius, Lithuania',
    'Tallinn, Estonia',
  ])('rejects %s', (loc) => {
    expect(isTargetLocation(loc)).toBe(false)
  })
})

describe('isTargetLocation with a trailing country name', () => {
  it.each(['Hanover, Germany', 'Esch-sur-Alzette, Luxembourg', 'Munich, Bavaria, Germany'])('accepts %s', (loc) => {
    expect(isTargetLocation(loc)).toBe(true)
  })
})

describe('isTargetLocation strict (worldwide company job boards)', () => {
  it.each(['Hybrid', 'NYC', 'SEA, SF', 'Utah', 'East Houston, Texas', 'Middletown, Pennslyvania', 'Fürth'])('rejects %s', (loc) => {
    expect(isTargetLocation(loc, { strict: true })).toBe(false)
  })
  it.each(['Munich', 'Berlin, Germany', 'Hannover, Germany', 'Remote (DE)', 'Ludwigshafen am Rhein', 'Luxembourg'])('accepts %s', (loc) => {
    expect(isTargetLocation(loc, { strict: true })).toBe(true)
  })
  it('lenient mode still accepts an unknown bare town', () => {
    expect(isTargetLocation('Fürth')).toBe(true)
  })
})
