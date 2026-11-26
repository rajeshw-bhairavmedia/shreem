import { X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { createAdminColor } from './adminApi'
import { card, input } from './shared'
import type { ColorMaster } from '../types'

interface Props {
  isOpen: boolean
  onClose: () => void
  onCreated: (color: ColorMaster) => void
}

export default function ColorQuickCreateModal({ isOpen, onClose, onCreated }: Props) {
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [hexCode, setHexCode] = useState('#000000')
  const [codeTouched, setCodeTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!isOpen) return null

  const handleNameChange = (val: string) => {
    setName(val)
    if (!codeTouched) {
      // Suggest 3-letter code from words or first characters (e.g. "Royal Blue" -> "RBL", "Ivory" -> "IVO")
      const words = val.trim().split(/\s+/)
      let suggested = ''
      if (words.length >= 3) {
        suggested = words.slice(0, 3).map((w) => w[0]).join('')
      } else if (words.length === 2) {
        suggested = words[0].slice(0, 2) + words[1][0]
      } else if (words[0].length >= 3) {
        suggested = words[0].slice(0, 3)
      } else {
        suggested = words[0]
      }
      setCode(suggested.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))
    }
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)

    const cleanName = name.trim()
    const cleanCode = code.trim().toUpperCase()
    const cleanHex = hexCode.trim()

    if (!cleanName) return setError('Color name is required.')
    if (!cleanCode || !/^[A-Z0-9_-]{1,20}$/.test(cleanCode)) {
      return setError('Color code must be 1-20 uppercase letters, numbers, or dashes.')
    }
    if (!/^#[0-9A-Fa-f]{6}$/.test(cleanHex)) {
      return setError('HEX code must be in #RRGGBB format.')
    }

    setBusy(true)
    try {
      const created = await createAdminColor({
        name: cleanName,
        code: cleanCode,
        hexCode: cleanHex,
        isActive: true,
      })
      onCreated(created)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create color.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
      <div className={`${card} max-w-md w-full p-6 shadow-xl relative animate-in fade-in zoom-in-95 duration-150`}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold">Add New Color</h3>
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
              Color Name
            </label>
            <input
              required
              placeholder="e.g. Peacock Blue"
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              className={`${input} mt-1`}
              autoFocus
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-shreem-gray uppercase tracking-wider">
              Color Code (for SKU)
            </label>
            <input
              required
              placeholder="e.g. PCO"
              value={code}
              onChange={(e) => {
                setCodeTouched(true)
                setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20))
              }}
              className={`${input} mt-1 font-mono uppercase`}
            />
            <p className="text-[11px] text-shreem-gray mt-1">
              Used in SKUs (e.g. PRD00001-{code || 'CODE'}-M). Immutable once used.
            </p>
          </div>

          <div>
            <label className="text-xs font-semibold text-shreem-gray uppercase tracking-wider">
              Color Swatch (HEX)
            </label>
            <div className="flex items-center gap-3 mt-1">
              <input
                type="color"
                value={hexCode}
                onChange={(e) => setHexCode(e.target.value)}
                className="w-10 h-10 rounded border border-shreem-black/15 cursor-pointer p-0.5 bg-white"
              />
              <input
                required
                value={hexCode}
                onChange={(e) => setHexCode(e.target.value)}
                placeholder="#000000"
                className={`${input} font-mono`}
              />
            </div>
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
              {busy ? 'Saving…' : 'Create Color'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
