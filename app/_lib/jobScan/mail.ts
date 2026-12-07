import nodemailer from 'nodemailer'
import { formatLocations } from './log'
import { sortRanked } from './rank'
import type { Grade, ScanJob } from './types'

const ENV_NAMES = ['GMAIL_USER', 'GMAIL_APP_PASSWORD', 'JOB_SCAN_MAIL_TO'] as const

export function missingMailEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  return ENV_NAMES.filter((n) => !env[n])
}

const esc = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const GRADE_EMOJI: Record<Grade, string> = {
  'Strong Fit': '✅',
  'Good Fit': '👍',
  'Moderate Fit': '🟡',
  'Weak Fit': '🟠',
  'Poor Fit': '❌',
}

export function gradeEmoji(grade: Grade): string {
  return GRADE_EMOJI[grade]
}

const WARNING = '职业目标未填写，职业方向分数参考性低'

function markers(j: ScanJob): string {
  const r = j.rank!
  const m: string[] = []
  if (r.flagged) m.push('⚠')
  if (r.urgent) m.push('🔥')
  if (j.preferred) m.push('📍')
  return m.join(' ')
}

function flagLine(j: ScanJob): string | null {
  const r = j.rank!
  if (!r.flagged) return null
  const parts: string[] = []
  if (r.language.verdict === 'FLAG') parts.push(`语言: "${r.language.quote}"`)
  if (r.location.verdict === 'FLAG') parts.push(`地点: ${r.location.note}`)
  return parts.length ? `⚠ ${parts.join(' / ')}` : '⚠'
}

export function buildEmail(
  jobs: ScanJob[],
  date: string,
  careerGoalsMissing: boolean,
): { subject: string; html: string; text: string } {
  const ranked = sortRanked(jobs).filter((j) => j.rank && !j.rankError)
  const main = ranked.filter((j) => !j.rank!.excluded)
  const excluded = ranked.filter((j) => j.rank!.excluded)
  const strong = main.filter((j) => j.rank!.grade === 'Strong Fit').length
  const good = main.filter((j) => j.rank!.grade === 'Good Fit').length
  const subject = `岗位推送 ${date} · ${strong} Strong / ${good} Good`

  const text: string[] = [subject, '']
  const html: string[] = [
    '<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;color:#222;max-width:680px">',
    `<h2 style="margin:0 0 12px">${esc(subject)}</h2>`,
  ]
  if (careerGoalsMissing) {
    text.push(WARNING, '')
    html.push(`<p style="background:#fff4e5;border:1px solid #f0c36d;padding:8px 12px;border-radius:6px">${WARNING}</p>`)
  }

  if (main.length) {
    const fit = (j: ScanJob) => `${gradeEmoji(j.rank!.grade)} ${j.rank!.grade}`
    main.forEach((j, i) => text.push(`${i + 1}. ${j.rank!.total} ${fit(j)} · ${j.title} — ${j.company} — ${j.url}`))
    text.push('')
    const th = 'text-align:left;padding:6px 8px;border-bottom:2px solid #ddd;background:#f6f6f6'
    const td = 'padding:6px 8px;border-bottom:1px solid #eee;vertical-align:top'
    html.push('<table style="border-collapse:collapse;width:100%;margin:0 0 16px">')
    html.push(`<tr><th style="${th}">#</th><th style="${th}">分数</th><th style="${th}">匹配</th><th style="${th}">岗位</th><th style="${th}">公司</th><th style="${th}">链接</th></tr>`)
    main.forEach((j, i) => {
      html.push(
        `<tr><td style="${td};color:#888">${i + 1}</td><td style="${td};font-weight:600">${j.rank!.total}</td>` +
          `<td style="${td};white-space:nowrap">${esc(fit(j))}</td>` +
          `<td style="${td}">${esc(j.title)}</td>` +
          `<td style="${td}">${esc(j.company)}</td><td style="${td}"><a href="${esc(j.url)}">打开</a></td></tr>`,
      )
    })
    html.push('</table>')
  }

  for (const j of main) {
    const r = j.rank!
    const mk = markers(j)
    const loc = formatLocations(j.locations)
    const flag = flagLine(j)
    text.push(`[${r.total}] ${r.grade} ${mk ? mk + ' ' : ''}${j.title}`.replace(/\s+/g, ' '))
    text.push(`${j.company}${loc ? ' · ' + loc : ''}`)
    text.push(j.url)
    if (flag) text.push(flag)
    if (r.strengths.length) text.push(`优势: ${r.strengths.join('；')}`)
    if (r.gaps.length) text.push(`不足: ${r.gaps.join('；')}`)
    text.push('')

    html.push('<div style="border-top:1px solid #ddd;padding:10px 0">')
    html.push(
      `<div><strong>${r.total}</strong> · ${esc(r.grade)} ${esc(mk)} <a href="${esc(j.url)}" style="font-weight:600">${esc(j.title)}</a></div>`,
    )
    html.push(`<div style="color:#555">${esc(j.company)}${loc ? ' · ' + esc(loc) : ''}</div>`)
    if (flag) html.push(`<div style="color:#b45309">${esc(flag)}</div>`)
    if (r.strengths.length) html.push(`<div>优势: ${esc(r.strengths.join('；'))}</div>`)
    if (r.gaps.length) html.push(`<div>不足: ${esc(r.gaps.join('；'))}</div>`)
    html.push('</div>')
  }

  if (excluded.length) {
    text.push('已排除')
    html.push('<h3 style="margin:16px 0 6px">已排除</h3><ul style="color:#666;padding-left:18px">')
    for (const j of excluded) {
      const line = `${j.title} · ${j.company} — ${j.rank!.excludedReason ?? ''}`
      text.push(line)
      html.push(`<li>${esc(line)}</li>`)
    }
    html.push('</ul>')
  }
  html.push('</div>')

  return { subject, html: html.join('\n'), text: text.join('\n') }
}

export type SendMail = (m: { subject: string; html: string; text: string }) => Promise<void>

export const gmailSend: SendMail = async (m) => {
  const missing = missingMailEnv()
  if (missing.length) throw new Error(`缺少邮件环境变量: ${missing.join(', ')}`)
  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD },
  })
  await transport.sendMail({
    from: process.env.GMAIL_USER,
    to: process.env.JOB_SCAN_MAIL_TO,
    subject: m.subject,
    html: m.html,
    text: m.text,
  })
}
