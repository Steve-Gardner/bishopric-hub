import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { format, parseISO } from 'date-fns'
import AutoTextarea from '../../components/AutoTextarea'
import PencilIcon from '../../components/PencilIcon'
import ReorderList from '../../components/ReorderList'
import { ROLES } from '../../data/roles'
import { ROLE_LABEL, describeEntry, nextOrder, sortEntries, youthByLastSpoke } from '../../data/sacrament'
import { conflictFor, lookupPerson, placeEntry, resolvePerson, type Who } from '../../data/sacramentPeople'
import { HIGH_COUNCILOR, POSITIONS, STAKE_LEADERS, TITLES, YOUTH_SPEAKER, buildScript, emptyBaby, emptyVisitor, defaultAnswers, RELATIONS, defaultTitle, isOne, nameOf, type Baby, type Block, type ConductorRole, type HymnAnswer, type ScriptAnswers, type Visitor } from '../../data/script'
import { listStore, memberStore, sacramentStore, settingStore } from '../../data/store'
import type { Member, SacramentEntry, SacramentRole, Youth } from '../../data/types'

interface Props {
  date: string
  entries: SacramentEntry[]
  members: Member[]
  youth: Youth[]
  conducting: string // from the Conducting Schedule
  leaders: string[] // the bishop and his counselors, as named in Roles
  fastDefault: boolean // whether the Conducting Schedule calls this a fast Sunday
  onConducting: (name: string) => void // writes the choice back to the Conducting Schedule
  onChange: () => void // after the program changes (a musical number added or moved), so it can be read again
  onClose: () => void
}

const answersKey = (date: string) => `script:${date}`
const manualKey = (date: string) => `script:${date}:edited`

// Anything in [square brackets] is something still to be filled in; show it so it can't be missed.
function Marked({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\[[^\]]+\]|_{3,})/g).map((part, i) =>
        /^(\[[^\]]+\]|_{3,})$/.test(part) ? <mark key={i} className={part.startsWith('_') ? 'script-gap script-blank' : 'script-gap'}>{part}</mark> : <Fragment key={i}>{part}</Fragment>,
      )}
    </>
  )
}

// A name chosen from a short list kept in Setup, with Other for someone not on it.
function NamePick({ label, value, names, onChange }: { label: string; value: string; names: string[]; onChange: (v: string) => void }) {
  const [typing, setTyping] = useState(() => value !== '' && !names.includes(value))
  const other = typing || (value !== '' && !names.includes(value))
  return (
    <label>{label}
      <select value={other ? '__other' : value} onChange={(ev) => {
        if (ev.target.value === '__other') { setTyping(true); onChange('') } else { setTyping(false); onChange(ev.target.value) }
      }}>
        <option value="">Choose</option>
        {names.map((n) => <option key={n} value={n}>{n}</option>)}
        <option value="__other">Other</option>
      </select>
      {other && <input aria-label={`${label}, other`} value={value} placeholder="Type a name" onChange={(ev) => onChange(ev.target.value)} />}
    </label>
  )
}

// The conducting script for one Sunday: a short wizard for what the program doesn't already say, and the
// finished script below it, ready to print or save as a PDF.
export default function ScriptSheet({ date, entries, members, youth, conducting, leaders, fastDefault, onConducting, onChange, onClose }: Props) {
  const [answers, setAnswers] = useState<ScriptAnswers | null>(null)
  const [extraRows, setExtraRows] = useState(0) // empty boxes added with + for another visiting leader
  const nameOfVisitor = (v: Visitor) => STAKE_LEADERS.find((l) => l.key === v.who)?.name ?? v.name.trim()
  type Pulled = { announcements: string; releases: string; sustainings: string }
  // This Sunday's Sacrament Announcements, Releases and Sustainings on the Bishopric Agenda
  const [agenda, setAgenda] = useState<Pulled>({ announcements: '', releases: '', sustainings: '' })
  const loaded = useRef(false)
  const [musicPeople, setMusicPeople] = useState<{ organists: string[]; leaders: string[] }>({ organists: [], leaders: [] }) // kept in Setup
  const [musicType, setMusicType] = useState<'musical' | 'choir' | 'intermediate'>('musical')
  const [music, setMusic] = useState({ performers: '', title: '', number: '' })
  const [addingMusic, setAddingMusic] = useState(false)
  const [hosed, setHosed] = useState(false) // the whole bishopric is away
  // Adding, swapping or removing a speaker or prayer here changes the Sacrament program itself.
  const [addingPart, setAddingPart] = useState(false)
  const [partKind, setPartKind] = useState<SacramentRole>('youth-speaker')
  const [part, setPart] = useState({ name: '', youth: '', affiliation: '' })
  const [partError, setPartError] = useState('')
  const [changing, setChanging] = useState<string | null>(null)
  const [changeTo, setChangeTo] = useState('')
  // The script as edited by hand for this Sunday only; null while it still follows Meeting Setup.
  const [manual, setManual] = useState<Block[] | null>(null)
  const [editing, setEditing] = useState(false)
  const [pane, setPane] = useState<'form' | 'script'>('form') // which half shows on a narrow screen; wide screens show both
  const [reading, setReading] = useState(false) // wide screens: hide the setup and give the script the whole sheet in larger type

  useEffect(() => {
    let alive = true
    Promise.all([settingStore.list(), listStore.list()]).then(([all, lists]) => {
      if (!alive) return
      const pull = (key: string) =>
        lists.filter((i) => i.list === `${key}@${date}`).sort((a, b) => a.order - b.order)
          .map((i) => [i.text, i.notes?.replace(/\s*\n\s*/g, ' ').trim()].filter(Boolean).join(': ')).join('\n')
      setAgenda({ announcements: pull('agenda:announcements'), releases: pull('agenda:releases'), sustainings: pull('agenda:sustainings') })
      const names = (key: string) => lists.filter((i) => i.list === key).sort((a, b) => a.order - b.order).map((i) => i.text)
      setMusicPeople({ organists: names('music:organists'), leaders: names('music:leaders') })
      const byId = Object.fromEntries(all.map((s) => [s.id, s.value]))
      let saved: Partial<ScriptAnswers> = {}
      try { saved = JSON.parse(byId[answersKey(date)] ?? '{}') } catch { /* start fresh */ }
      const base = defaultAnswers(entries, saved)
      try { setManual(byId[manualKey(date)] ? (JSON.parse(byId[manualKey(date)]) as Block[]) : null) } catch { /* ignore */ }
      setAnswers(base)
      loaded.current = true
    })
    return () => { alive = false }
    // The entries are only used to suggest hymns the first time; later edits are the person's own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date])

  // Remember what was typed for this Sunday.
  useEffect(() => {
    if (!answers || !loaded.current) return
    const t = setTimeout(() => {
      settingStore.save({ id: answersKey(date), value: JSON.stringify(answers) })
    }, 400)
    return () => clearTimeout(t)
  }, [answers, date])

  const manualLoaded = useRef(false)
  useEffect(() => {
    if (!loaded.current) return
    if (!manualLoaded.current) { manualLoaded.current = true; return }
    const t = setTimeout(() => {
      if (manual) settingStore.save({ id: manualKey(date), value: JSON.stringify(manual) })
      else settingStore.remove(manualKey(date))
    }, 400)
    return () => clearTimeout(t)
  }, [manual, date])

  const sorted = useMemo(() => sortEntries(entries), [entries])
  const named = useMemo(() => {
    const people: Record<string, { entry: SacramentEntry; name: string; group?: 'young-men' | 'young-women'; title?: string }> = {}
    for (const e of sorted) {
      const y = e.youthId ? youth.find((x) => x.id === e.youthId) : undefined
      const member = members.find((m) => m.id === e.memberId)
      const name = y?.name ?? member?.name ?? e.details?.name ?? ''
      if (['invocation', 'benediction', 'youth-speaker', 'adult-speaker', 'speaker'].includes(e.role)) people[e.id] = { entry: e, name, group: y?.group, title: member?.title }
    }
    return people
  }, [sorted, youth, members])

  if (!answers) return null

  // Musical numbers and speakers can be put in any order; prayers stay first and last.
  const movable = sorted.filter((e) => ['youth-speaker', 'adult-speaker', 'speaker', 'intermediate', 'musical', 'choir'].includes(e.role))
  const opening = sorted.find((e) => e.role === 'invocation')
  const closing = sorted.find((e) => e.role === 'benediction')
  const canAddMusic = musicType === 'intermediate' ? music.title.trim() !== '' || music.number.trim() !== '' : music.title.trim() !== '' || (musicType === 'musical' && music.performers.trim() !== '')
  const addMusic = async () => {
    if (!canAddMusic) return
    const details: Record<string, string> = {}
    if (music.title.trim()) details.title = music.title.trim()
    if (musicType === 'intermediate' && music.number.trim()) details.number = music.number.trim().replace(/^#/, '')
    if (musicType !== 'intermediate' && music.performers.trim()) details[musicType === 'choir' ? 'director' : 'performers'] = music.performers.trim()
    await sacramentStore.save({ id: crypto.randomUUID(), date, role: musicType, order: nextOrder(entries), details })
    setMusic({ performers: '', title: '', number: '' })
    setAddingMusic(false)
    onChange()
  }
  const removeEntry = async (e: SacramentEntry) => { await sacramentStore.remove(e.id); onChange() }
  // Dropping a row somewhere new: the speakers and musical numbers take the places they already held, in the new order.
  const reorder = async (ids: string[]) => {
    const slots = sorted.map((e, i) => (movable.includes(e) ? i : -1)).filter((i) => i >= 0)
    const all = [...sorted]
    ids.forEach((id, n) => { all[slots[n]] = sorted.find((e) => e.id === id)! })
    await Promise.all(all.map((x, n) => sacramentStore.save({ ...x, order: n })))
    onChange()
  }
  const nameOfWho = (who: Who) => (who.memberId ? members.find((m) => m.id === who.memberId)?.name : youth.find((y) => y.id === who.youthId)?.name) ?? 'That person'
  const taken = (who: Who, ignoreId?: string) => {
    const other = conflictFor(entries, who, ignoreId)
    return other ? `${nameOfWho(who)} is already on the program as ${ROLE_LABEL[other.role]}.` : ''
  }
  const forgetTitle = (id: string) => {
    const { [id]: _gone, ...rest } = answers.titles
    return rest
  }
  const addPartEntry = async () => {
    const name = part.name.trim()
    const entry: SacramentEntry = { id: crypto.randomUUID(), date, role: partKind }
    if (partKind === 'youth-speaker') {
      if (!part.youth) { setPartError('Choose a youth.'); return }
      const clash = taken({ youthId: part.youth })
      if (clash) { setPartError(clash); return }
      entry.youthId = part.youth
    } else if (partKind === 'speaker') {
      if (!name) { setPartError('Enter a name.'); return }
      entry.details = { name, ...(part.affiliation.trim() ? { affiliation: part.affiliation.trim() } : {}) }
    } else {
      if (!name) { setPartError('Enter a name.'); return }
      const known = lookupPerson(partKind, name, members, youth)
      const clash = known ? taken(known) : ''
      if (clash) { setPartError(clash); return }
      const who = await resolvePerson(partKind, name, members, youth)
      if (who.memberId) entry.memberId = who.memberId
      if (who.youthId) entry.youthId = who.youthId
    }
    await Promise.all(placeEntry(sorted, entry).map((x) => sacramentStore.save(x)))
    setAddingPart(false)
    setPart({ name: '', youth: '', affiliation: '' })
    setPartError('')
    onChange()
  }
  const changePerson = async (e: SacramentEntry) => {
    const value = changeTo.trim()
    if (!value) { setPartError('Choose or enter someone.'); return }
    let next: SacramentEntry
    if (e.role === 'youth-speaker') {
      const clash = taken({ youthId: value }, e.id)
      if (clash) { setPartError(clash); return }
      next = { ...e, youthId: value }
    } else if (e.role === 'speaker') {
      next = { ...e, details: { ...e.details, name: value } }
    } else {
      const known = lookupPerson(e.role, value, members, youth)
      const clash = known ? taken(known, e.id) : ''
      if (clash) { setPartError(clash); return }
      const who = await resolvePerson(e.role, value, members, youth)
      next = { ...e, memberId: who.memberId, youthId: who.youthId }
    }
    await sacramentStore.save(next)
    setAnswers({ ...answers, titles: forgetTitle(e.id) }) // a new person needs a title of their own
    setChanging(null)
    setPartError('')
    onChange()
  }
  const removePart = async (e: SacramentEntry) => {
    await sacramentStore.remove(e.id)
    setAnswers({ ...answers, titles: forgetTitle(e.id) })
    onChange()
  }
  // Each "absent" box only appears once the one before it is checked; clearing one clears the ones after it.
  const setAbsent = (k: 'bishopAbsent' | 'firstAbsent' | 'secondAbsent', on: boolean) => {
    const next: ScriptAnswers = { ...answers, [k]: on || undefined }
    if (!on && k === 'bishopAbsent') { next.firstAbsent = undefined; next.secondAbsent = undefined }
    if (!on && k === 'firstAbsent') next.secondAbsent = undefined
    setAnswers(next)
    if (on && k === 'secondAbsent') setHosed(true)
  }
  const set = <K extends keyof ScriptAnswers>(k: K, v: ScriptAnswers[K]) => setAnswers({ ...answers, [k]: v })
  const merged = {
    announcements: answers.announcements ?? agenda.announcements,
    releases: answers.releases ?? agenda.releases,
    sustainings: answers.sustainings ?? agenda.sustainings,
  }
  // Brother or Sister is kept in the directory the first time it is chosen, so no one is asked twice.
  const rememberTitle = async (memberId: string | undefined, title: string) => {
    const m = members.find((x) => x.id === memberId)
    if (!m || (title !== 'Brother' && title !== 'Sister') || m.title === title) return
    await memberStore.save({ ...m, title })
    onChange()
  }
  const listLines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean)
  const directoryMatch = (line: string) => members.find((m) => m.name.toLowerCase() === nameOf(line).toLowerCase())
  // With exactly one person on a list, their title is shown to be set: it comes from the directory when the name matches.
  const titleFor = (k: 'releases' | 'sustainings') => {
    const items = listLines(merged[k])
    if (!isOne(items)) return undefined
    const own = k === 'releases' ? answers.releaseTitle : answers.sustainTitle
    return own ?? directoryMatch(items[0])?.title ?? ''
  }
  const releaseTitle = titleFor('releases')
  const sustainTitle = titleFor('sustainings')
  const titleToggle = (k: 'releases' | 'sustainings') => {
    const value = k === 'releases' ? releaseTitle : sustainTitle
    if (value === undefined) return null
    const key = k === 'releases' ? 'releaseTitle' : 'sustainTitle'
    return (
      <label className="title-pick">
        <select value={value} aria-label={`Brother or Sister for the one person ${k === 'releases' ? 'released' : 'sustained'}`}
          onChange={(ev) => { set(key, ev.target.value); rememberTitle(directoryMatch(listLines(merged[k])[0])?.id, ev.target.value) }}>
          <option value="">him/her</option>
          {TITLES.slice(0, 2).map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <span>{k === 'releases' ? 'Released' : 'Sustained'}<small className="muted">for his/her wording</small></span>
      </label>
    )
  }
  // A list that comes from the agenda: shows the agenda's items until it is edited here.
  const pulled = (k: keyof Pulled, label: string, hint: string) => (
    <>
      <label>{label}
        <textarea rows={3} value={merged[k]} placeholder={hint} onChange={(ev) => set(k, ev.target.value)} />
      </label>
      {(k === 'releases' || k === 'sustainings') && titleToggle(k)}
      {answers[k] !== undefined && answers[k] !== agenda[k] && (
        <button type="button" className="link-btn" onClick={() => setAnswers({ ...answers, [k]: undefined })}>Use the agenda’s list again</button>
      )}
    </>
  )
  const hymn = (k: 'openingHymn' | 'sacramentHymn' | 'closingHymn', label: string) => {
    const h: HymnAnswer = answers[k]
    const missing = !h.number.trim() && !h.title.trim()
    return (
      <div key={k}>
        <div className="row script-hymn">
          <label>{label} #<input inputMode="numeric" value={h.number} onChange={(ev) => set(k, { ...h, number: ev.target.value })} /></label>
          <label>Title<input value={h.title} onChange={(ev) => set(k, { ...h, title: ev.target.value })} /></label>
        </div>
        {missing && <p className="muted small">Not on the program yet. Type it here to add it to the script.</p>}
      </div>
    )
  }

  // The bishop presides: his name from Roles, once one has been entered there.
  const bishop = leaders[0] ?? ''
  const presiding = bishop && bishop !== ROLES[0].label ? `Bishop ${bishop.replace(/^Bishop\s+/i, '')}` : ''
  const conductorRole: ConductorRole = !conducting ? 'other' : conducting === leaders[0] ? 'bishop' : conducting === leaders[1] ? 'first' : conducting === leaders[2] ? 'second' : 'other'
  const bishopConducting = conductorRole === 'bishop'
  const fast = answers.fastSunday ?? fastDefault // a fast and testimony meeting, unless changed here
  const nameIn = (i: number) => (leaders[i] && leaders[i] !== ROLES[i].label ? leaders[i] : '')
  const dyslexic = answers.dyslexic ?? bishopConducting // on for the bishop unless someone turns it off
  const standard = buildScript({ date, fastSunday: fast, conductorRole, counselors: { first: nameIn(1), second: nameIn(2) }, answers: { ...answers, ...merged, presiding, releaseTitle, sustainTitle }, conducting: ROLES.some((r) => r.label === conducting) ? '' : conducting, entries: sorted, people: named })
  const blocks = manual ?? standard

  // The browser names a saved PDF after the page title, so the title is the date and script while printing.
  const printScript = () => {
    const before = document.title
    document.title = `${date} Sacrament Meeting Script`
    const restore = () => { document.title = before; window.removeEventListener('afterprint', restore) }
    window.addEventListener('afterprint', restore)
    window.print()
  }

  return createPortal(
    <div className="modal script-modal" onClick={onClose}>
      <div className={`sheet script-sheet${reading ? ' script-reading' : ''}`} role="dialog" aria-modal="true" aria-label="Conducting script" onClick={(ev) => ev.stopPropagation()}>
        <div className="script-tools no-print">
          <h2>Conducting Script · {format(parseISO(date), 'MMM d')}</h2>
          <div className="row actions">
            <button className="wide-only" aria-pressed={reading} onClick={() => setReading(!reading)}>{reading ? 'Show setup' : 'Script only'}</button>
            <button className="primary" onClick={printScript}>Print / Save PDF</button>
            <button onClick={onClose}>Close</button>
          </div>
        </div>

        <div className="script-tabs no-print">
          <button className={pane === 'form' ? 'primary' : ''} onClick={() => setPane('form')}>Meeting Setup</button>
          <button className={pane === 'script' ? 'primary' : ''} onClick={() => setPane('script')}>Script</button>
        </div>

        <div className={`script-body show-${pane}`}>
        <div className="script-wizard no-print">
          <h3 className="wiz-section">Presiding and Visitors</h3>
          <label>Conducting
            <select value={conducting} onChange={(ev) => {
              onConducting(ev.target.value)
              // The bishop's script is printed in the dyslexia-friendly font: choosing him turns it on, and choosing anyone else goes back to off.
              const bishop = ev.target.value === leaders[0]
              // The bishop is plainly there, so choosing him clears any "absent" boxes.
              setAnswers({ ...answers, dyslexic: bishop ? true : undefined, ...(bishop ? { bishopAbsent: undefined, firstAbsent: undefined, secondAbsent: undefined } : {}) })
            }}>
              {!leaders.includes(conducting) && <option value={conducting}>{conducting || 'No one'}</option>}
              {leaders.map((l, i) => <option key={l} value={l}>{l}{l !== ROLES[i].label ? ` (${ROLES[i].label})` : ''}</option>)}
            </select>
          </label>
          {(conductorRole === 'first' || conductorRole === 'second') && (
            <div className="absent-checks">
              <label className="wiz-check"><input type="checkbox" checked={!!answers.bishopAbsent} onChange={(ev) => setAbsent('bishopAbsent', ev.target.checked)} /> Bishop absent?</label>
              {answers.bishopAbsent && (
                <label className="wiz-check"><input type="checkbox" checked={!!answers.firstAbsent} onChange={(ev) => setAbsent('firstAbsent', ev.target.checked)} /> First counselor absent?</label>
              )}
              {answers.bishopAbsent && answers.firstAbsent && (
                <label className="wiz-check"><input type="checkbox" checked={!!answers.secondAbsent} onChange={(ev) => setAbsent('secondAbsent', ev.target.checked)} /> Second counselor absent?</label>
              )}
            </div>
          )}
          <h4 className="wiz-sub">Visiting leaders to recognize (if known)</h4>
          {(() => {
            // The first leader is chosen right away. More are added with the + button, one box each, so it is clear
            // which one a ✕ removes. Only rows with someone chosen are kept in the answers; a new empty row waits here.
            const blank = Math.max(extraRows, answers.visitors.length === 0 ? 1 : 0)
            const rows = [...answers.visitors, ...Array.from({ length: blank }, emptyVisitor)]
            const several = rows.length > 1
            const last = rows[rows.length - 1]
            return (
              <>
                {rows.map((v, i) => {
                  const isNew = i >= answers.visitors.length
                  const save = (next: Visitor) => {
                    const list = isNew ? [...answers.visitors, next] : answers.visitors.map((x, j) => (j === i ? next : x))
                    // Only one person can preside: checking one clears the rest.
                    const only = list.map((x) => (next.presiding && x !== next ? { ...x, presiding: false } : x))
                    set('visitors', only.filter((x) => x.who !== ''))
                    if (isNew && next.who !== '') setExtraRows(Math.max(0, extraRows - 1))
                  }
                  const remove = () => {
                    if (isNew) setExtraRows(Math.max(0, extraRows - 1))
                    else set('visitors', answers.visitors.filter((_, j) => j !== i))
                  }
                  return (
                    <div className={`visitor-row ${several ? 'visitor-box' : ''}`} key={i}>
                      <label>Name
                        <select value={v.who} onChange={(ev) => {
                          const leader = STAKE_LEADERS.find((l) => l.key === ev.target.value)
                          save({ ...v, who: ev.target.value, position: leader ? leader.position : v.position })
                        }}>
                          <option value="">Choose</option>
                          {STAKE_LEADERS.map((l) => <option key={l.key} value={l.key}>{l.name}</option>)}
                          <option value="other">Other</option>
                        </select>
                        {v.who === 'other' && <input aria-label="Name" value={v.name} placeholder="Type a name" onChange={(ev) => save({ ...v, name: ev.target.value })} />}
                      </label>
                      <label>Position
                        <select value={v.position} disabled={v.who === ''} onChange={(ev) => save({ ...v, position: ev.target.value })}>
                          <option value=""> </option>
                          {Object.entries(POSITIONS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                          <option value="other">Other</option>
                        </select>
                        {v.position === 'other' && <input aria-label="Position" value={v.positionText} placeholder="Type a position" onChange={(ev) => save({ ...v, positionText: ev.target.value })} />}
                      </label>
                      {v.who === 'other' && (
                        <label className="wiz-check presiding-check">
                          <input type="checkbox" checked={!!v.presiding} onChange={(ev) => save({ ...v, presiding: ev.target.checked })} /> Presiding?
                        </label>
                      )}
                      {(several || !isNew) && <button type="button" className="danger visitor-x" aria-label={`Remove ${nameOfVisitor(v) || 'this visiting leader'}`} onClick={remove}>✕</button>}
                    </div>
                  )
                })}
                {last.who !== '' && (
                  <button type="button" className="visitor-add" aria-label="Add another visiting leader" title="Add another visiting leader" onClick={() => setExtraRows(extraRows + 1)}>+</button>
                )}
              </>
            )
          })()}

          <h3 className="wiz-section">Announcements</h3>
          {pulled('announcements', 'Announcements', 'Event, date, time, location, what to bring')}

          <h3 className="wiz-section">Music</h3>
          <div className="row">
            <NamePick label="Organist" value={answers.pianist} names={musicPeople.organists} onChange={(v) => set('pianist', v)} />
            <NamePick label="Music leader" value={answers.chorister} names={musicPeople.leaders} onChange={(v) => set('chorister', v)} />
          </div>
          {hymn('openingHymn', 'Opening hymn')}
          {hymn('sacramentHymn', 'Sacrament hymn')}
          {hymn('closingHymn', 'Closing hymn')}
          <h4 className="wiz-sub">Musical numbers and intermediate hymn</h4>
          {sorted.filter((e) => e.role === 'musical' || e.role === 'choir' || e.role === 'intermediate').map((e) => (
            <div className="music-row" key={e.id}>
              <span><strong>{describeEntry(e).headline}</strong> <small className="muted">{describeEntry(e).label}{describeEntry(e).sub ? ` · ${describeEntry(e).sub}` : ''}</small></span>
              <button type="button" className="danger" aria-label={`Remove ${describeEntry(e).headline}`} onClick={() => removeEntry(e)}>✕</button>
            </div>
          ))}
          {addingMusic ? (
            <div className="music-form">
              <label>Kind
                <select value={musicType} onChange={(ev) => setMusicType(ev.target.value as 'musical' | 'choir' | 'intermediate')}>
                  <option value="musical">Special Musical Number</option>
                  <option value="choir">Ward Choir Number</option>
                  <option value="intermediate">Intermediate Hymn</option>
                </select>
              </label>
              {musicType === 'intermediate' ? (
                <label>Hymn number<input value={music.number} placeholder="e.g. 85" onChange={(ev) => setMusic({ ...music, number: ev.target.value })} /></label>
              ) : (
                <label>{musicType === 'choir' ? 'Director (optional)' : 'Performer(s)'}
                  <input value={music.performers} onChange={(ev) => setMusic({ ...music, performers: ev.target.value })} />
                </label>
              )}
              <label>{musicType === 'intermediate' ? 'Hymn title' : 'Song Title'}<input value={music.title} onChange={(ev) => setMusic({ ...music, title: ev.target.value })} /></label>
              <div className="row actions">
                <button type="button" className="primary" disabled={!canAddMusic} onClick={addMusic}>Add</button>
                <button type="button" onClick={() => { setAddingMusic(false); setMusic({ performers: '', title: '', number: '' }) }}>Cancel</button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => setAddingMusic(true)}>+ Add Musical Number or Intermediate Hymn</button>
          )}

          <h3 className="wiz-section">Callings</h3>
          {pulled('releases', 'Releases (one per line)', 'Name as Calling')}
          {pulled('sustainings', 'Sustainings (one per line)', 'Name as Calling')}

          <h3 className="wiz-section">Other Business</h3>
          <label className="wiz-check">
            <input type="checkbox" checked={answers.stakeBusiness} onChange={(ev) => setAnswers({ ...answers, stakeBusiness: ev.target.checked, stakeWho: ev.target.checked ? answers.stakeWho : '' })} /> Stake business
          </label>
          {answers.stakeBusiness && (
            <div className="stake-name">
              <label>Who will conduct the stake business?
                <input value={answers.stakeWho} placeholder="Leave blank to write it in" onChange={(ev) => set('stakeWho', ev.target.value)} />
              </label>
            </div>
          )}
          <label className="wiz-check"><input type="checkbox" checked={fast} onChange={(ev) => set('fastSunday', ev.target.checked)} /> Fast and testimony meeting</label>
          {!fast && <label className="wiz-check"><input type="checkbox" checked={!!answers.primaryProgram} onChange={(ev) => set('primaryProgram', ev.target.checked)} /> Primary program</label>}
          <label className="wiz-check"><input type="checkbox" checked={answers.babyBlessings} onChange={(ev) => set('babyBlessings', ev.target.checked)} /> Baby blessing</label>
          {answers.babyBlessings && (
            <div className="baby-names">
              {answers.babies.map((b, i) => {
                const update = (next: Partial<Baby>) => set('babies', answers.babies.map((x, j) => (j === i ? { ...x, ...next } : x)))
                const several = answers.babies.length > 1
                return (
                  <div className={`baby-box ${several ? 'visitor-box' : ''}`} key={i}>
                    <div className="row">
                      <label>Child’s name{several ? ` ${i + 1}` : ''}
                        <input value={b.name} placeholder="Leave blank to write it in" onChange={(ev) => update({ name: ev.target.value })} />
                      </label>
                      <label>Girl or boy
                        <select value={b.gender} onChange={(ev) => update({ gender: ev.target.value as Baby['gender'] })}>
                          <option value="">Not said</option>
                          <option value="girl">Girl</option>
                          <option value="boy">Boy</option>
                        </select>
                      </label>
                    </div>
                    <div className="row">
                      <label>Blessing given by
                        <input value={b.blesser} placeholder="Leave blank to write it in" onChange={(ev) => update({ blesser: ev.target.value })} />
                      </label>
                      <label>Relationship
                        <select value={b.relation} onChange={(ev) => update({ relation: ev.target.value as Baby['relation'] })}>
                          {RELATIONS.map((r) => <option key={r} value={r}>{r}</option>)}
                        </select>
                      </label>
                    </div>
                    {b.relation === 'Other' && (
                      <label>How are they related? (for example, uncle)
                        <input value={b.relationText} onChange={(ev) => update({ relationText: ev.target.value })} />
                      </label>
                    )}
                    {several && <button type="button" className="danger visitor-x" aria-label={`Remove child ${i + 1}`} onClick={() => set('babies', answers.babies.filter((_, j) => j !== i))}>✕</button>}
                  </div>
                )
              })}
              <button type="button" onClick={() => set('babies', [...answers.babies, emptyBaby()])}>+ Add another child</button>
            </div>
          )}

          <h3 className="wiz-section">Prayers and Speakers</h3>
          {!fast && answers.primaryProgram && movable.length > 0 && <p className="muted small">Primary program: speakers and musical numbers are left out of the script.</p>}
          {fast && movable.length > 0 && <p className="muted small">Fast Sunday: speakers and musical numbers are left out of the script.</p>}
          {sorted.length === 0 && <p className="muted small">Nothing on the program yet. Add prayers and speakers on the Sacrament tab.</p>}
          {(() => {
            const isSpeaker = (e: SacramentEntry) => ['youth-speaker', 'adult-speaker', 'speaker'].includes(e.role)
            const personRow = (e: SacramentEntry) => {
              const n = named[e.id]
              const chosen = answers.titles[e.id] ?? defaultTitle(n.name, n.group, e.details?.affiliation, n.title) ?? ''
              if (changing === e.id) {
                return (
                  <div className="change-row">
                    {e.role === 'youth-speaker' ? (
                      <select autoFocus value={changeTo} onChange={(ev) => setChangeTo(ev.target.value)} aria-label="Choose a youth">
                        <option value="">Choose a youth</option>
                        {youthByLastSpoke(youth, [], '').map(({ youth: y }) => <option key={y.id} value={y.id}>{y.name}</option>)}
                      </select>
                    ) : (
                      <input autoFocus list={e.role === 'speaker' ? undefined : 'wiz-people'} value={changeTo} placeholder="Type or choose a name" onChange={(ev) => setChangeTo(ev.target.value)} />
                    )}
                    <button type="button" className="primary" onClick={() => changePerson(e)}>Save</button>
                    <button type="button" onClick={() => { setChanging(null); setPartError('') }}>Cancel</button>
                  </div>
                )
              }
              return (
                <>
                  <label className="title-pick">
                    <select value={chosen} onChange={(ev) => { set('titles', { ...answers.titles, [e.id]: ev.target.value }); rememberTitle(e.memberId, ev.target.value) }} aria-label={`Title for ${n.name}`}>
                      <option value=""> </option>
                      {TITLES.map((t) => <option key={t} value={t}>{t}</option>)}
                      {isSpeaker(e) && <option value={YOUTH_SPEAKER}>{YOUTH_SPEAKER}</option>}
                      {isSpeaker(e) && <option value={HIGH_COUNCILOR}>{HIGH_COUNCILOR}</option>}
                    </select>
                    <span>{n.name || 'Unknown'}<small className="muted">{ROLE_LABEL[e.role]}</small></span>
                  </label>
                  <span className="part-actions">
                    <button type="button" aria-label={`Change who is ${ROLE_LABEL[e.role]}`} title="Change who" onClick={() => { setChanging(e.id); setChangeTo(e.role === 'youth-speaker' ? e.youthId ?? '' : n.name); setPartError('') }}><PencilIcon /></button>
                    <button type="button" className="danger" aria-label={`Remove ${n.name}`} title="Remove" onClick={() => removePart(e)}>✕</button>
                  </span>
                </>
              )
            }
            const fixed = (e?: SacramentEntry) => e && <div className="speaker-row fixed-row">{named[e.id] && personRow(e)}</div>
            const kinds: { role: SacramentRole; label: string }[] = [
              ...(opening ? [] : [{ role: 'invocation' as const, label: 'Opening Prayer' }]),
              ...(closing ? [] : [{ role: 'benediction' as const, label: 'Closing Prayer' }]),
              { role: 'youth-speaker', label: 'Youth Speaker' },
              { role: 'adult-speaker', label: 'Adult Speaker' },
              { role: 'speaker', label: 'Visiting Speaker' },
            ]
            return (
              <>
                {fixed(opening)}
                {movable.length > 1 && <p className="muted small drag-hint">Drag <span aria-hidden="true">⋮⋮</span> to change the order.</p>}
                <ReorderList
                  items={movable}
                  onReorder={reorder}
                  render={(e, handle) => (
                    <div className="speaker-row">
                      {handle}
                      {named[e.id] ? personRow(e) : (
                        <div className="title-pick">
                          <span className="kind-tag">{ROLE_LABEL[e.role]}</span>
                          <span>{describeEntry(e).headline}{describeEntry(e).sub && <small className="muted">{describeEntry(e).sub}</small>}</span>
                        </div>
                      )}
                    </div>
                  )}
                />
                {fixed(closing)}
                {partError && !addingPart && <p role="alert" className="form-error">{partError}</p>}
                <datalist id="wiz-affiliations"><option value="High Councilor" /></datalist>
                <datalist id="wiz-people">
                  {members.map((m) => <option key={m.id} value={m.name} />)}
                  {youth.map((y) => <option key={y.id} value={y.name} />)}
                </datalist>
                {addingPart ? (
                  <div className="music-form">
                    <label>Add
                      <select value={partKind} onChange={(ev) => { setPartKind(ev.target.value as SacramentRole); setPartError('') }}>
                        {kinds.map((k) => <option key={k.role} value={k.role}>{k.label}</option>)}
                      </select>
                    </label>
                    {partKind === 'youth-speaker' ? (
                      <label>Youth
                        <select value={part.youth} onChange={(ev) => setPart({ ...part, youth: ev.target.value })}>
                          <option value="">{youth.length ? 'Choose a youth' : 'Add youth in Setup first'}</option>
                          {youthByLastSpoke(youth, [], '').map(({ youth: y }) => <option key={y.id} value={y.id}>{y.name}</option>)}
                        </select>
                      </label>
                    ) : (
                      <label>Name
                        <input list={partKind === 'speaker' ? undefined : 'wiz-people'} value={part.name} placeholder="Type or choose a name" onChange={(ev) => setPart({ ...part, name: ev.target.value })} />
                      </label>
                    )}
                    {partKind === 'speaker' && (
                      <label>Who they are (e.g. High Councilor)<input list="wiz-affiliations" value={part.affiliation} onChange={(ev) => setPart({ ...part, affiliation: ev.target.value })} /></label>
                    )}
                    {partError && <p role="alert" className="form-error">{partError}</p>}
                    <div className="row actions">
                      <button type="button" className="primary" onClick={addPartEntry}>Add</button>
                      <button type="button" onClick={() => { setAddingPart(false); setPartError('') }}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <button type="button" onClick={() => { setAddingPart(true); setPartKind(kinds[0].role); setPartError('') }}>+ Add Speaker or Prayer</button>
                )}
                <p className="muted small">Changes here also update the Sacrament tab, so the speaker list and “not asked lately” stay in step.</p>
              </>
            )
          })()}
        </div>

        <div className="script-column">
        <div className="script-edit-bar no-print">
          {manual && !editing && <span className="muted small">Edited by hand for this Sunday.</span>}
          <button type="button" role="switch" aria-checked={dyslexic} className={`switch ${dyslexic ? 'on' : ''}`} onClick={() => set('dyslexic', !dyslexic)}>
            <span className="switch-label">Dyslexia font</span>
            <span className="track" aria-hidden="true"><span className="thumb" /></span>
          </button>
          <button type="button" className={editing ? 'primary' : ''} onClick={() => setEditing(!editing)}>
            {editing ? 'Done' : <><PencilIcon /> Edit</>}
          </button>
        </div>
        {manual && (
          <p className="script-edited-note no-print">
            This script has been edited by hand. It applies to this Sunday only, and changes in Meeting Setup no longer update it.{' '}
            <button type="button" className="link-btn" onClick={() => { setManual(null); setEditing(false) }}>Reset to the standard script</button>
          </p>
        )}
        <article className={`script-page${editing ? ' is-editing' : ''}${dyslexic ? ' dys-font' : ''}`}>
          {blocks.map((b, i) => {
            if (editing) {
              const value = b.kind === 'list' ? b.items.join('\n') : b.text
              const change = (v: string) =>
                setManual(blocks.map((x, j) => (j !== i ? x : x.kind === 'list' ? { ...x, items: v.split('\n') } : { ...x, text: v })))
              return <AutoTextarea multiline key={i} className={`script-edit script-edit-${b.kind}`} value={value} aria-label={`Edit ${b.kind}`} onChange={(ev) => change(ev.target.value)} />
            }
            switch (b.kind) {
              case 'title': return <h1 key={i}>{b.text}</h1>
              case 'sub': return <h4 key={i}><Marked text={b.text} /></h4>
              case 'heading': return <h3 key={i} className="script-heading">{b.text}</h3>
              case 'cue': return <p key={i} className="script-cue">[{b.text}]</p>
              case 'list': return <ul key={i}>{b.items.filter(Boolean).map((x, j) => <li key={j}><Marked text={x} /></li>)}</ul>
              default: return <p key={i} className="script-say"><Marked text={b.text} /></p>
            }
          })}
        </article>
        </div>
        </div>
      </div>
      {hosed && (
        <div className="modal splat-modal no-print" role="alertdialog" aria-label="The whole bishopric is gone" onClick={(ev) => { ev.stopPropagation(); setHosed(false) }}>
          <div className="splat" role="button" tabIndex={0} autoFocus aria-label="Close" onClick={() => setHosed(false)} onKeyDown={(ev) => { if (ev.key === 'Escape' || ev.key === 'Enter' || ev.key === ' ') setHosed(false) }}>
            <svg viewBox="0 0 420 380" aria-hidden="true">
              <path d="M210 42 C240 8 274 52 302 34 C336 14 352 72 342 100 C386 104 408 152 374 180 C406 216 386 270 344 272 C350 316 302 350 272 324 C246 360 198 356 184 320 C146 344 100 320 108 280 C62 286 26 244 54 208 C20 176 42 124 88 120 C72 78 112 42 146 68 C158 36 194 22 210 42 Z" />
              <circle cx="52" cy="62" r="14" /><circle cx="22" cy="104" r="7" /><circle cx="384" cy="48" r="11" /><circle cx="404" cy="332" r="9" />
              <circle cx="40" cy="328" r="12" /><circle cx="86" cy="354" r="6" /><circle cx="330" cy="366" r="7" />
              <path d="M180 318 C176 346 190 372 196 372 C204 372 204 346 202 322 Z" /><path d="M262 322 C262 350 272 376 278 376 C286 376 284 350 280 322 Z" />
            </svg>
            <p><strong>The whole bishopric<br />is gone.</strong><br />We’re hosed.</p>
          </div>
        </div>
      )}
    </div>,
    document.body,
  )
}
