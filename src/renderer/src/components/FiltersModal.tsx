import { useState } from 'react'
import { motion } from 'framer-motion'
import type { FilterKind, SourceFilter } from '@shared/filters'
import { FILTER_FIELDS, FILTER_KINDS, KEYABLE_KINDS, newFilter } from '@shared/filters'
import type { SceneSource } from '@shared/studio'
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, CloseIcon, TrashIcon } from '../icons'
import { SimpleField } from './Fields'

interface Props {
  source: SceneSource
  /** Applies a change at once: the stage behind the dialog is the preview. */
  onPatch: (change: Partial<SceneSource>) => void
  onClose: () => void
}

const MAX_FILTERS = 16

/**
 * The filters on a source: which ones, in what order, and each one's settings.
 * They are applied top to bottom.
 */
export default function FiltersModal({ source, onPatch, onClose }: Props) {
  const filters = source.filters ?? []
  const [selectedId, setSelectedId] = useState<string | null>(filters[0]?.id ?? null)
  const selected = filters.find((f) => f.id === selectedId) ?? null

  const set = (next: SourceFilter[]): void => onPatch({ filters: next })
  const patch = (id: string, change: Partial<SourceFilter>): void =>
    set(filters.map((f) => (f.id === id ? { ...f, ...change, id: f.id, kind: f.kind } : f)))

  const offered = FILTER_KINDS.filter(
    (k) => k.kind !== 'chroma' || KEYABLE_KINDS.includes(source.kind)
  )

  const add = (kind: FilterKind): void => {
    if (filters.length >= MAX_FILTERS) return
    const filter = newFilter(crypto.randomUUID(), kind)
    set([...filters, filter])
    setSelectedId(filter.id)
  }

  const move = (index: number, delta: -1 | 1): void => {
    const to = index + delta
    if (to < 0 || to >= filters.length) return
    const next = [...filters]
    ;[next[index], next[to]] = [next[to], next[index]]
    set(next)
  }

  return (
    <motion.div
      className="overlay light"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <motion.div
        className="modal tool-modal wide"
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 14, scale: 0.98 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      >
        <div className="modal-head">
          <h2>Filters - {source.name}</h2>
          <div className="spacer" />
          <button className="btn icon ghost" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="modal-body tool-split">
          <div className="tool-list">
            {filters.map((filter, index) => (
              <div
                key={filter.id}
                className={`tool-row ${filter.id === selectedId ? 'active' : ''} ${
                  filter.enabled ? '' : 'off'
                }`}
                onClick={() => setSelectedId(filter.id)}
              >
                <span
                  className={`studio-check ${filter.enabled ? 'on' : ''}`}
                  title={filter.enabled ? 'Switch this filter off' : 'Switch this filter on'}
                  onClick={(e) => {
                    e.stopPropagation()
                    patch(filter.id, { enabled: !filter.enabled })
                  }}
                />
                <span className="studio-row-name">{filter.name}</span>
                <button
                  className="btn icon sm ghost"
                  title="Apply earlier"
                  disabled={index === 0}
                  onClick={(e) => {
                    e.stopPropagation()
                    move(index, -1)
                  }}
                >
                  <ArrowUpIcon size={12} />
                </button>
                <button
                  className="btn icon sm ghost"
                  title="Apply later"
                  disabled={index === filters.length - 1}
                  onClick={(e) => {
                    e.stopPropagation()
                    move(index, 1)
                  }}
                >
                  <ArrowDownIcon size={12} />
                </button>
                <button
                  className="btn icon sm ghost"
                  title="Remove this filter"
                  onClick={(e) => {
                    e.stopPropagation()
                    set(filters.filter((f) => f.id !== filter.id))
                    if (selectedId === filter.id) setSelectedId(null)
                  }}
                >
                  <TrashIcon size={12} />
                </button>
              </div>
            ))}
            {filters.length === 0 && <div className="hint">No filters yet. Add one below.</div>}

            <div className="section-label">Add a filter</div>
            {offered.map((k) => (
              <button
                key={k.kind}
                className="tool-add"
                disabled={filters.length >= MAX_FILTERS}
                onClick={() => add(k.kind)}
              >
                <span className="t">{k.label}</span>
                <span className="hint">{k.description}</span>
              </button>
            ))}
          </div>

          <div className="tool-settings">
            {selected ? (
              <div className="source-form">
                <div className="field wide">
                  <label>Name</label>
                  <input
                    className="input"
                    value={selected.name}
                    maxLength={60}
                    onChange={(e) => patch(selected.id, { name: e.target.value })}
                  />
                </div>
                {FILTER_FIELDS[selected.kind]
                  .filter((field) => !field.showIf || field.showIf(selected))
                  .map((field) => (
                    <SimpleField
                      key={field.key}
                      field={field}
                      value={selected[field.key]}
                      onChange={(value) => patch(selected.id, { [field.key]: value })}
                    />
                  ))}
                {selected.kind === 'chroma' && (
                  <div className="hint wide">
                    Pick the screen's colour, then raise Similarity until the background is gone and
                    Smoothness until the edge stops looking cut out. Light the screen evenly: no
                    setting makes up for a shadow across it.
                  </div>
                )}
                {selected.kind === 'scroll' && (
                  <div className="hint wide">
                    The source wraps at its own edges, so make its box as wide as the gap you want
                    between one pass and the next.
                  </div>
                )}
              </div>
            ) : (
              <div className="hint">
                Choose a filter on the left to change its settings. Filters are applied from the top
                of the list down.
              </div>
            )}
          </div>
        </div>

        <div className="modal-foot">
          <div className="spacer" />
          <button className="btn primary" onClick={onClose}>
            <CheckIcon />
            Done
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}
