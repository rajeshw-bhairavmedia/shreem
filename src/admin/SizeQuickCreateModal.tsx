import { X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { createAdminSize } from './adminApi'
import { card, input } from './shared'
import type { SizeMaster } from '../types'

interface Props {
  isOpen: boolean
  onClose: () => void
  onCreated: (size: SizeMaster) => void
}

export default function SizeQuickCreateModal({ isOpen, onClose, onCreated }: Props) {
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [codeTouched, setCodeTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!isOpen) return null

  const handleNameChange = (val: string) => {
    setName(val)
    if (!codeTouched) {
      setCode(val.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, ''))
    }
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)

    const cleanName = name.trim()
    const cleanCode = code.trim().toUpperCase()

    if (!cleanName) return setError('Size name is required.')
    if (!cleanCode || !/^[A-Z0-9_-]{1,20}$/.test(cleanCode)) {
      return setError('Size code must be 1-20 uppercase letters, numbers, or dashes.')
    }

    setBusy(true)
    try {
      const created = await createAdminSize({
        name: cleanName,
        code: cleanCode,
        isActive: true,
      })
      onCreated(created)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create size.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
      <div className={`${card} max-w-md w-full p-6 shadow-xl relative animate-in fade-in zoom-in-95 duration-150`}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold">Add New Size</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-full text-shreem-gray hover:text-shreem-black"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && <p className="mb-4 text-xs text-red-600 bg-red-50 p-2.5 rounded">{error}</p>}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="text-xs font-semibold text-shreem-gray uppercase tracking-wider">
              Size Name / Label
            </label>
            <input
              required
              placeholder="e.g. 4XL"
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              className={`${input} mt-1`}
              autoFocus
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-shreem-gray uppercase tracking-wider">
              Size Code (for SKU)
            </label>
            <input
              required
              placeholder="e.g. 4XL"
              value={code}
              onChange={(e) => {
                setCodeTouched(true)
                setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20))
              }}
              className={`${input} mt-1 font-mono uppercase`}
            />
            <p className="text-[11px] text-shreem-gray mt-1">
              Used in SKUs (e.g. PRD00001-NBL-{code || 'SIZE'}). Immutable once used.
            </p>
          </div>

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-shreem-black/10">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="px-4 py-2 text-sm text-shreem-gray hover:text-shreem-black"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="btn-primary !px-5 !py-2 text-sm disabled:opacity-60"
            >
              {busy ? 'Saving…' : 'Create Size'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
