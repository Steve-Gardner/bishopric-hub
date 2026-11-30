import { useEffect, useMemo, useState } from 'react'
import { memberStore, sacramentStore, settingStore } from '../../data/store'
import type { Member } from '../../data/types'

// The ward's adults. Sacrament prayers and adult speakers are chosen from this list, and "Not asked lately"
// on the Sacrament tab is built from it.
export default function WardMembersSetup() {
  const [members, setMembers] = useState<Member[]>([])
  const [names, setNames] = useState('')
  const [onlyUnset, setOnlyUnset] = useState(false)
  const [filled, setFilled] = useState('')

  const reload = async () => setMembers(await memberStore.list())
  useEffect(() => { reload() }, [])
  const sorted = useMemo(() => [...members].sort((a, b) => a.name.localeCompare(b.name)), [members])
  const unset = members.filter((m) => !m.title).length
  const shown = onlyUnset ? sorted.filter((m) => !m.title) : sorted

  // Brother or Sister, set once; tapping the chosen one again clears it.
  const setTitle = async (m: Member, title: 'Brother' | 'Sister') => {
    const { title: _old, ...rest } = m
    await memberStore.save(m.title === title ? rest : { ...rest, title })
    reload()
  }

  // Titles already chosen for past prayers and speakers tell us who is a Brother and who a Sister.
  const fillFromScripts = async () => {
    const [settings, entries] = await Promise.all([settingStore.list(), sacramentStore.list()])
    const memberOf = new Map(entries.filter((e) => e.memberId).map((e) => [e.id, e.memberId as string]))
    const found = new Map<string, 'Brother' | 'Sister'>()
    for (const st of settings) {
      if (!st.id.startsWith('script:') || st.id.endsWith(':edited')) continue
      try {
        const titles = (JSON.parse(st.value) as { titles?: Record<string, string> }).titles ?? {}
        for (const [entryId, t] of Object.entries(titles)) {
          const id = memberOf.get(entryId)
          if (id && (t === 'Brother' || t === 'Sister')) found.set(id, t)
        }
      } catch { /* skip a setting that isn't a script */ }
    }
    const todo = members.filter((m) => !m.title && found.has(m.id))
    await Promise.all(todo.map((m) => memberStore.save({ ...m, title: found.get(m.id) })))
    setFilled(todo.length ? `Set ${todo.length} from titles already chosen in past scripts.` : 'Nothing new to fill in from past scripts.')
    reload()
  }

  const add = async () => {
    const existing = new Set(members.map((m) => m.name.toLowerCase()))
    const fresh = names.split(/[\n,]/).map((n) => n.trim()).filter((n) => n && !existing.has(n.toLowerCase()))
    await Promise.all(fresh.map((name) => memberStore.save({ id: crypto.randomUUID(), name })))
    setNames('')
    reload()
  }

  const remove = async (m: Member) => {
    if (!confirm(`Remove ${m.name} and the meeting items that name them?`)) return
    const items = (await sacramentStore.list()).filter((e) => e.memberId === m.id)
    await Promise.all(items.map((e) => sacramentStore.remove(e.id)))
    await memberStore.remove(m.id)
    reload()
  }

  return (
    <>
      <form onSubmit={(ev) => { ev.preventDefault(); add() }}>
        <label>Add names (one per line, or comma-separated)
          <textarea rows={4} value={names} onChange={(ev) => setNames(ev.target.value)} placeholder={'Jane Smith\nJohn Doe'} />
        </label>
        <button type="submit" className="primary" disabled={!names.trim()}>Add</button>
      </form>
      <p className="muted small">Names typed into a prayer or adult speaker are added here automatically.</p>
      <p className="muted small">Set Brother or Sister once and the script uses it for titles and for him/her.</p>
      <div className="row actions">
        <label className="wiz-check"><input type="checkbox" checked={onlyUnset} onChange={(ev) => setOnlyUnset(ev.target.checked)} /> Needs setting ({unset})</label>
        <button type="button" onClick={fillFromScripts}>Fill from past scripts</button>
      </div>
      {filled && <p className="muted small" role="status">{filled}</p>}
      <ul className="plain">
        {shown.map((m) => (
          <li key={m.id}>
            {m.name}
            <span className="part-actions">
              {(['Brother', 'Sister'] as const).map((t) => (
                <button key={t} type="button" className={m.title === t ? 'primary' : ''} aria-pressed={m.title === t} onClick={() => setTitle(m, t)}>{t}</button>
              ))}
              <button className="danger" aria-label={`Remove ${m.name}`} onClick={() => remove(m)}>✕</button>
            </span>
          </li>
        ))}
        {members.length === 0 && <li className="muted">No members yet.</li>}
      </ul>
    </>
  )
}
