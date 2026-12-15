import { CaretRightIcon, PushPinIcon, PushPinSlashIcon } from '@phosphor-icons/react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type Folder, type Topic, warm } from './data'
import { CharmIcon, FileIcon, To } from './ui'

// A pinned folder or file, saved per course in the order the user arranged them.
export type Pin = `folder:${number}` | `file:${number}`

type Shared = {
  expanded: number[]
  toggle: (id: number) => void
  selected?: number
  course: number
  after: () => void
  pins: Pin[]
  togglePin: (pin: Pin) => void
}

function PinButton({ pin, name, shared }: { pin: Pin; name: string; shared: Shared }) {
  const on = shared.pins.includes(pin)
  return (
    <button
      type="button"
      className="pin"
      title={on ? 'Unpin' : 'Pin to top'}
      aria-label={on ? `Unpin ${name}` : `Pin ${name} to top`}
      aria-pressed={on}
      onClick={() => shared.togglePin(pin)}
    >
      {on ? <PushPinSlashIcon size={14} /> : <PushPinIcon size={14} />}
    </button>
  )
}

function FileItem({ topic, shared, hint }: { topic: Topic; shared: Shared; hint?: string }) {
  return (
    <div className="item">
      <To
        search={{ course: shared.course, file: topic.id }}
        after={shared.after}
        className="row leaf"
        title={hint ? `${hint} / ${topic.title}` : topic.title}
        draggable={false}
        aria-current={shared.selected === topic.id ? 'page' : undefined}
      >
        <FileIcon topic={topic} />
        <span>{topic.title}</span>
      </To>
      <PinButton pin={`file:${topic.id}`} name={topic.title} shared={shared} />
    </div>
  )
}

// `openKey` lets the pinned copy of a folder open and close apart from its place in the tree.
function FolderItem({
  folder,
  shared,
  openKey = folder.id,
}: {
  folder: Folder
  shared: Shared
  openKey?: number
}) {
  const open = shared.expanded.includes(openKey)
  return (
    <>
      <div className="item">
        <button
          type="button"
          className="row folder"
          aria-expanded={open}
          onClick={() => {
            // Opening a folder usually means opening one of its first files next.
            if (!open) for (const t of folder.topics.slice(0, 2)) warm(t)
            shared.toggle(openKey)
          }}
        >
          <CaretRightIcon size={11} weight="bold" className="caret" />
          <CharmIcon name={open ? 'folder_open' : 'folder'} />
          <span>{folder.title}</span>
        </button>
        <PinButton pin={`folder:${folder.id}`} name={folder.title} shared={shared} />
      </div>
      {open && (
        <div className="branch">
          <ul>
            {folder.topics.map((t) => (
              <li key={t.id}>
                <FileItem topic={t} shared={shared} />
              </li>
            ))}
          </ul>
          <Folders folders={folder.modules} shared={shared} />
        </div>
      )}
    </>
  )
}

function Folders({ folders, shared }: { folders: Folder[]; shared: Shared }) {
  return (
    <ul>
      {folders.map((folder) => (
        <li key={folder.id}>
          <FolderItem folder={folder} shared={shared} />
        </li>
      ))}
    </ul>
  )
}

type Found = { folder: Folder; path: string } | { topic: Topic; path: string }
function lookup(folders: Folder[]) {
  const found = new Map<Pin, Found>()
  const walk = (list: Folder[], path: string[]) => {
    for (const folder of list) {
      const here = [...path, folder.title]
      found.set(`folder:${folder.id}`, { folder, path: path.join(' / ') })
      for (const topic of folder.topics)
        found.set(`file:${topic.id}`, { topic, path: here.join(' / ') })
      walk(folder.modules, here)
    }
  }
  walk(folders, [])
  return found
}

// Swallow the click that ends a drag, so dropping a file doesn't also open it.
function swallowClick() {
  const stop = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
  }
  window.addEventListener('click', stop, { capture: true, once: true })
  setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0)
}

// Pinned folders and files above the tree. Drag one to move it: with a mouse, press and move;
// on a touch screen, press and hold, then move. Alt+↑/↓ moves the focused one.
function Pinned({
  folders,
  shared,
  setPins,
}: {
  folders: Folder[]
  shared: Shared
  setPins: (pins: Pin[]) => void
}) {
  const found = useMemo(() => lookup(folders), [folders])
  const items = shared.pins.filter((p) => found.has(p))
  const [drag, setDrag] = useState<{ pin: Pin; order: Pin[] } | null>(null)
  const list = useRef<HTMLUListElement>(null)
  const pointer = useRef({ y: 0, grab: 0 })
  const tops = useRef(new Map<string, number>())
  // Moving a row in the DOM drops keyboard focus, so it is put back after Alt+arrow moves.
  const refocus = useRef<Pin | null>(null)
  const shown = drag?.order ?? items
  // Pins whose items LEARN no longer lists stay saved, after the rest.
  const commit = (order: Pin[]) => setPins([...order, ...shared.pins.filter((p) => !found.has(p))])

  // The lifted row follows the pointer; the others slide out of its way.
  function place() {
    const ul = list.current
    const li = ul?.querySelector<HTMLElement>('.lifted')
    if (!ul || !li) return
    const y = pointer.current.y - ul.getBoundingClientRect().top - pointer.current.grab
    const at = Math.max(0, Math.min(ul.clientHeight - li.offsetHeight, y))
    li.style.transform = `translateY(${at - li.offsetTop}px)`
  }
  useLayoutEffect(() => {
    const ul = list.current
    if (refocus.current) {
      const row = ul?.querySelector<HTMLElement>(`[data-pin="${refocus.current}"] .row`)
      if (row && document.activeElement !== row) row.focus()
      refocus.current = null
    }
    if (!drag || !ul) {
      tops.current.clear()
      return
    }
    for (const li of ul.children as HTMLCollectionOf<HTMLElement>) {
      const key = li.dataset.pin ?? ''
      const before = tops.current.get(key)
      if (key !== drag.pin && before !== undefined && before !== li.offsetTop)
        li.animate(
          [{ transform: `translateY(${before - li.offsetTop}px)` }, { transform: 'none' }],
          {
            duration: 160,
            easing: 'cubic-bezier(0.2, 0, 0, 1)',
          },
        )
      tops.current.set(key, li.offsetTop)
    }
    place()
  })

  function start(e: React.PointerEvent<HTMLLIElement>, pin: Pin) {
    const li = e.currentTarget
    // Only the pinned row itself picks it up, not its button or the files of an open folder.
    const target = e.target as Element
    if (e.button !== 0 || target.closest('.pin') || target.closest('.item')?.parentElement !== li)
      return
    const id = e.pointerId
    const touch = e.pointerType !== 'mouse'
    const x0 = e.clientX
    const y0 = e.clientY
    let order = items
    let active = false
    pointer.current = { y: y0, grab: y0 - li.getBoundingClientRect().top }
    const begin = () => {
      active = true
      setDrag({ pin, order })
      if (touch) navigator.vibrate?.(8)
    }
    const hold = touch ? setTimeout(begin, 380) : undefined
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return
      if (!active) {
        const moved = Math.hypot(ev.clientX - x0, ev.clientY - y0)
        // A touch that moves before the hold is a scroll; a mouse that moves is a drag.
        if (touch) return moved > 8 && finish()
        if (moved < 5) return
        begin()
      }
      pointer.current.y = ev.clientY
      const others = [...(list.current?.children ?? [])].filter(
        (el): el is HTMLElement => el instanceof HTMLElement && el.dataset.pin !== pin,
      )
      const index = others.filter((el) => {
        const r = el.getBoundingClientRect()
        return r.top + r.height / 2 < ev.clientY
      }).length
      const rest = order.filter((p) => p !== pin)
      const next = [...rest.slice(0, index), pin, ...rest.slice(index)]
      if (next.join() !== order.join()) {
        order = next
        setDrag({ pin, order })
      } else place()
    }
    // While dragging on a touch screen, the finger moves the row, not the sidebar.
    const block = (ev: TouchEvent) => {
      if (active) ev.preventDefault()
    }
    const menu = (ev: Event) => ev.preventDefault()
    const finish = () => {
      clearTimeout(hold)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      window.removeEventListener('touchmove', block)
      li.removeEventListener('contextmenu', menu)
      if (!active) return
      swallowClick()
      for (const el of list.current?.querySelectorAll<HTMLElement>('.lifted') ?? [])
        el.style.transform = ''
      setDrag(null)
      if (order.join() !== items.join()) commit(order)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    if (touch) {
      window.addEventListener('touchmove', block, { passive: false })
      li.addEventListener('contextmenu', menu)
    }
  }

  if (!items.length) return null
  return (
    <section className="pinned" aria-label="Pinned">
      <h4>Pinned</h4>
      <ul ref={list} className={drag ? 'dragging' : undefined}>
        {shown.map((pin, i) => {
          const item = found.get(pin)
          if (!item) return null
          return (
            <li
              key={pin}
              data-pin={pin}
              className={drag?.pin === pin ? 'lifted' : undefined}
              onPointerDown={(e) => start(e, pin)}
              onKeyDown={(e) => {
                if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
                e.preventDefault()
                const to = i + (e.key === 'ArrowUp' ? -1 : 1)
                if (to < 0 || to >= items.length) return
                const rest = items.filter((p) => p !== pin)
                refocus.current = pin
                commit([...rest.slice(0, to), pin, ...rest.slice(to)])
              }}
            >
              {'folder' in item ? (
                <FolderItem folder={item.folder} shared={shared} openKey={-item.folder.id} />
              ) : (
                <FileItem topic={item.topic} shared={shared} hint={item.path} />
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export function Tree({
  folders,
  setPins,
  ...shared
}: Shared & { folders: Folder[]; setPins: (pins: Pin[]) => void }) {
  return (
    <>
      <Pinned folders={folders} shared={shared} setPins={setPins} />
      <Folders folders={folders} shared={shared} />
    </>
  )
}
