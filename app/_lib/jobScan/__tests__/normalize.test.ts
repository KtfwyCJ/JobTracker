import { describe, it, expect } from 'vitest'
import {
  normalizeTitle,
  normalizeCompany,
  isGermanTitle,
  matchesDirection,
  isPreferredLocation,
  mergeDuplicates,
} from '../normalize'
import { DEFAULT_CONFIG } from '../config'
import type { RawScanJob } from '../types'

const DIRECTION = DEFAULT_CONFIG.directionWords

describe('normalize', () => {
  it('normalizeTitle strips gender suffixes', () => {
    expect(normalizeTitle('Senior Frontend Engineer (m/w/d)')).toBe('senior frontend engineer')
    expect(normalizeTitle('senior frontend engineer (f/m/x)')).toBe('senior frontend engineer')
    expect(normalizeTitle('Senior Frontend Engineer (all genders)')).toBe('senior frontend engineer')
    expect(normalizeTitle('Senior Frontend Engineer (w/m/d)')).toBe('senior frontend engineer')
    expect(normalizeTitle('Senior Frontend Engineer (m/f/d)')).toBe('senior frontend engineer')
    expect(normalizeTitle('Senior Frontend Engineer (gn)')).toBe('senior frontend engineer')
    expect(normalizeTitle('Senior Frontend Engineer (gn*)')).toBe('senior frontend engineer')
    expect(normalizeTitle('Senior Frontend Engineer (m/w/divers)')).toBe('senior frontend engineer')
    expect(normalizeTitle('Senior Frontend Engineer (w/m/div)')).toBe('senior frontend engineer')
    expect(normalizeTitle('Senior Frontend Engineer (w/m/div.)')).toBe('senior frontend engineer')
    expect(normalizeTitle('Senior Frontend Engineer m/w/d')).toBe('senior frontend engineer')
    expect(normalizeTitle('Senior Frontend Engineer - m/w/d')).toBe('senior frontend engineer')
    // a slash inside the role is not a gender marker
    expect(normalizeTitle('Frontend/Backend Engineer')).toBe('frontend/backend engineer')
  })

  it('normalizeCompany strips legal suffixes', () => {
    expect(normalizeCompany('Celonis SE')).toBe('celonis')
    expect(normalizeCompany('Celonis')).toBe('celonis')
    expect(normalizeCompany('Foo GmbH')).toBe('foo')
    expect(normalizeCompany('Foo AG')).toBe('foo')
    expect(normalizeCompany('Foo GmbH & Co. KG')).toBe('foo')
    expect(normalizeCompany('Foo Inc.')).toBe('foo')
    expect(normalizeCompany('Foo Ltd')).toBe('foo')
  })

  it('isGermanTitle', () => {
    for (const t of ['Softwareentwickler (m/w/d)', 'Werkstudent Frontend', 'Fullstack Entwickler', 'KI-Ingenieur', 'Leiter Softwareentwicklung', 'Praktikum AI']) {
      expect(isGermanTitle(t), t).toBe(true)
    }
    for (const t of ['Senior Frontend Engineer (m/w/d)', 'AI Engineer', 'Platform Engineer – Kubernetes', 'Software Engineer, München']) {
      expect(isGermanTitle(t), t).toBe(false)
    }
  })

  it('matchesDirection', () => {
    for (const t of ['Platform Engineer', 'Front-End Developer', 'Fullstack Engineer', 'ML Engineer', 'Full Stack Developer', 'Front End Engineer']) {
      expect(matchesDirection(t, DIRECTION), t).toBe(true)
    }
    for (const t of ['Sales Manager', 'Accountant', 'Email Marketing Manager', 'HTML Content Editor']) {
      expect(matchesDirection(t, DIRECTION), t).toBe(false)
    }
  })

  it('isPreferredLocation', () => {
    for (const l of ['Berlin, Germany', 'Munich, Bavaria, Germany', 'München', 'Stuttgart, Baden-Württemberg, Germany', 'Karlsruhe', 'Mannheim']) {
      expect(isPreferredLocation(l), l).toBe(true)
    }
    for (const l of ['Hamburg, Germany', 'Remote']) {
      expect(isPreferredLocation(l), l).toBe(false)
    }
  })

  it('merges cross-source duplicates', () => {
    const base = { sourceId: '1', url: 'u', postedAt: '2026-12-01' }
    const raws: RawScanJob[] = [
      { ...base, company: 'Celonis SE', title: 'Senior Frontend Engineer (m/w/d)', location: 'Munich', source: 'linkedin', url: 'u1' },
      { ...base, company: 'Celonis', title: 'Senior Frontend Engineer', location: 'Berlin', source: 'freehire', url: 'u2', description: 'jd' },
    ]
    const out = mergeDuplicates(raws)
    expect(out).toHaveLength(1)
    expect(out[0].locations).toEqual(['Munich', 'Berlin'])
    expect(out[0].url).toBe('u1')
    expect(out[0].source).toBe('linkedin')
    expect(out[0].description).toBe('jd')
    expect(out[0].preferred).toBe(true)
  })
})
