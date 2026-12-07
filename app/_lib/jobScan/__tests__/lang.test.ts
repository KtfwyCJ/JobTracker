import { describe, it, expect } from 'vitest'
import { isGermanText } from '../lang'

const DE = `Wir sind ein schnell wachsendes Unternehmen und suchen dich als Software Engineer. Du entwickelst mit uns
moderne Anwendungen für unsere Kunden. Deine Aufgaben: Du bist verantwortlich für die Weiterentwicklung unserer
Plattform und arbeitest eng mit dem Team zusammen. Das bringst du mit: Erfahrung mit TypeScript und React, sehr gute
Deutschkenntnisse und eine strukturierte Arbeitsweise. Wir bieten dir flexible Arbeitszeiten und ein tolles Team.`

const EN = `We are a fast-growing company and we are looking for a Software Engineer to join our team. You will build
modern applications for our customers and work closely with the product team. What you bring: experience with
TypeScript and React, a structured way of working, and the will to learn. German is a plus (Deutschkenntnisse von Vorteil).
We offer flexible working hours and a great team in Berlin.`

describe('isGermanText', () => {
  it('recognises a German job description', () => {
    expect(isGermanText(DE)).toBe(true)
  })
  it('keeps an English description that mentions German skills', () => {
    expect(isGermanText(EN)).toBe(false)
  })
  it('is false for short or empty text', () => {
    expect(isGermanText('')).toBe(false)
    expect(isGermanText('Wir suchen dich')).toBe(false)
  })
  it('strips HTML before deciding', () => {
    expect(isGermanText(`<p>${DE}</p>`)).toBe(true)
  })
})
