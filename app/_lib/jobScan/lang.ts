import { htmlToText } from './jd'

// Function words that are frequent in job ads and unambiguous between German and English.
const GERMAN = new Set(
  ('und der die das mit für wir ihr sie ist sind ein eine einen einem einer zu von auf im den dem des nicht bei oder auch ' +
    'als werden wird du dich dir dein deine deinen deiner unser unsere unseren unserer über sowie sehr gute guten ' +
    'kenntnisse erfahrung aufgaben bieten suchen arbeiten bringst mitbringst verantwortlich')
    .split(' '),
)
const ENGLISH = new Set(
  ('the and to of with for we you our is are on as be will your this that from have who what work looking ' +
    'experience skills join build responsibilities requirements offer')
    .split(' '),
)

/** True when a job description is written in German (HTML is stripped first). Short texts are never German. */
export function isGermanText(text: string): boolean {
  const words = htmlToText(text).toLowerCase().match(/[a-zäöüß]+/g) ?? []
  if (words.length < 30) return false
  let de = 0
  let en = 0
  for (const w of words) {
    if (GERMAN.has(w)) de++
    else if (ENGLISH.has(w)) en++
  }
  return de >= 8 && de > en * 1.5
}
