import { Edit2, Palette, Plus, Ruler, Search, Trash2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import {
  deleteAdminColor,
  deleteAdminSize,
  fetchAdminColors,
  fetchAdminSizes,
  updateAdminColor,
  updateAdminSize,
} from './adminApi'
import ColorQuickCreateModal from './ColorQuickCreateModal'
import { card, input } from './shared'
import SizeQuickCreateModal from './SizeQuickCreateModal'
import type { ColorMaster, SizeMaster } from '../types'

export default function MasterDataPage() {
  const [activeTab, setActiveTab] = useState<'colors' | 'sizes'>('colors')
  const [colors, setColors] = useState<ColorMaster[]>([])
  const [sizes, setSizes] = useState<SizeMaster[]>([])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  const [colorModalOpen, setColorModalOpen] = useState(false)
  const [sizeModalOpen, setSizeModalOpen] = useState(false)

  // Edit states
  const [editingColor, setEditingColor] = useState<ColorMaster | null>(null)
  const [editingSize, setEditingSize] = useState<SizeMaster | null>(null)

  const loadData = async () => {
    setLoading(true)
    setError(null)
    try {
      const [colData, sizeData] = await Promise.all([
        fetchAdminColors({ search: search.trim() || undefined }),
        fetchAdminSizes({ search: search.trim() || undefined }),
      ])
      setColors(colData)
      setSizes(sizeData)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load master data.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [search])

  const handleToggleColorActive = async (c: ColorMaster) => {
    try {
      const updated = await updateAdminColor(c.id, { isActive: !c.isActive })
      setColors((list) => list.map((item) => (item.id === c.id ? updated : item)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update color.')
    }
  }

  const handleToggleSizeActive = async (s: SizeMaster) => {
    try {
      const updated = await updateAdminSize(s.id, { isActive: !s.isActive })
      setSizes((list) => list.map((item) => (item.id === s.id ? updated : item)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update size.')
    }
  }

  const handleDeleteColor = async (c: ColorMaster) => {
    if (!confirm(`Delete color "${c.name}" (${c.code})? This will fail if the color is referenced by any variant.`)) return
    setError(null)
    try {
      await deleteAdminColor(c.id)
      setColors((list) => list.filter((item) => item.id !== c.id))
      setSuccess(`Color "${c.name}" deleted.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete color. Deactivate it instead.')
    }
  }

  const handleDeleteSize = async (s: SizeMaster) => {
    if (!confirm(`Delete size "${s.name}" (${s.code})? This will fail if the size is referenced by any variant.`)) return
    setError(null)
    try {
      await deleteAdminSize(s.id)
      setSizes((list) => list.filter((item) => item.id !== s.id))
      setSuccess(`Size "${s.name}" deleted.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete size. Deactivate it instead.')
    }
  }

  const handleSaveColorEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingColor) return
    setError(null)
    try {
      const updated = await updateAdminColor(editingColor.id, {
        name: editingColor.name,
        hexCode: editingColor.hexCode,
        isActive: editingColor.isActive,
      })
      setColors((list) => list.map((item) => (item.id === updated.id ? updated : item)))
      setEditingColor(null)
      setSuccess(`Color "${updated.name}" updated.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save color edits.')
    }
  }

  const handleSaveSizeEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingSize) return
    setError(null)
    try {
      const updated = await updateAdminSize(editingSize.id, {
        name: editingSize.name,
        isActive: editingSize.isActive,
      })
      setSizes((list) => list.map((item) => (item.id === updated.id ? updated : item)))
      setEditingSize(null)
      setSuccess(`Size "${updated.name}" updated.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save size edits.')
    }
  }

  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-display font-black tracking-tight">Master Data</h1>
          <p className="text-sm text-shreem-gray mt-1">
            Centralized Color Master and Size Master for standardized product variants and SKUs.
          </p>
        </div>

        <div className="flex gap-2">
          {activeTab === 'colors' ? (
            <button
              onClick={() => setColorModalOpen(true)}
              className="btn-primary !px-4 !py-2 text-sm gap-1.5"
            >
              <Plus className="w-4 h-4" /> Add Color
            </button>
          ) : (
            <button
              onClick={() => setSizeModalOpen(true)}
              className="btn-primary !px-4 !py-2 text-sm gap-1.5"
            >
              <Plus className="w-4 h-4" /> Add Size
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 mb-4 rounded-lg bg-red-50 text-red-700 text-sm flex items-center justify-between">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="p-1 hover:text-red-900">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {success && (
        <div className="p-3 mb-4 rounded-lg bg-emerald-50 text-emerald-800 text-sm flex items-center justify-between">
          <span>{success}</span>
          <button onClick={() => setSuccess(null)} className="p-1 hover:text-emerald-950">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex border-b border-shreem-black/10 mb-6">
        <button
          onClick={() => setActiveTab('colors')}
          className={`flex items-center gap-2 px-6 py-3 border-b-2 font-medium text-sm transition-colors ${
            activeTab === 'colors'
              ? 'border-shreem-black text-shreem-black'
              : 'border-transparent text-shreem-gray hover:text-shreem-black'
          }`}
        >
          <Palette className="w-4 h-4" /> Colors ({colors.length})
        </button>
        <button
          onClick={() => setActiveTab('sizes')}
          className={`flex items-center gap-2 px-6 py-3 border-b-2 font-medium text-sm transition-colors ${
            activeTab === 'sizes'
              ? 'border-shreem-black text-shreem-black'
              : 'border-transparent text-shreem-gray hover:text-shreem-black'
          }`}
        >
          <Ruler className="w-4 h-4" /> Sizes ({sizes.length})
        </button>
      </div>

      {/* Search Bar */}
      <div className="mb-4 max-w-sm relative">
        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-shreem-gray" />
        <input
          type="text"
          placeholder={`Search ${activeTab} by name or code…`}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className={`${input} pl-9 text-sm`}
        />
      </div>

      {/* Colors Table */}
      {activeTab === 'colors' && (
        <div className={`${card} overflow-hidden`}>
          {loading ? (
            <p className="p-8 text-center text-shreem-gray text-sm">Loading colors…</p>
          ) : colors.length === 0 ? (
            <p className="p-8 text-center text-shreem-gray text-sm">No colors found.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-shreem-cream text-xs uppercase tracking-wider text-shreem-gray border-b border-shreem-black/5">
                  <tr>
                    <th className="py-3 px-4">Swatch</th>
                    <th className="py-3 px-4">Color Name</th>
                    <th className="py-3 px-4">Master Code</th>
                    <th className="py-3 px-4">HEX Code</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-shreem-black/5">
                  {colors.map((c) => (
                    <tr key={c.id} className={`hover:bg-shreem-cream/40 ${c.isActive ? '' : 'opacity-60'}`}>
                      <td className="py-3 px-4">
                        <span
                          className="inline-block w-6 h-6 rounded-full border border-shreem-black/20 shadow-xs"
                          style={{ backgroundColor: c.hexCode }}
                        />
                      </td>
                      <td className="py-3 px-4 font-medium">{c.name}</td>
                      <td className="py-3 px-4 font-mono font-bold text-xs text-amber-900 bg-amber-50/80 px-2 py-0.5 rounded w-max inline-block my-2">
                        {c.code}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-shreem-gray">{c.hexCode}</td>
                      <td className="py-3 px-4">
                        <button
                          onClick={() => handleToggleColorActive(c)}
                          className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                            c.isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-600'
                          }`}
                        >
                          {c.isActive ? 'Active' : 'Inactive'}
                        </button>
                      </td>
                      <td className="py-3 px-4 text-right space-x-2">
                        <button
                          onClick={() => setEditingColor(c)}
                          className="p-1.5 text-shreem-gray hover:text-shreem-black rounded"
                          title="Edit color"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleDeleteColor(c)}
                          className="p-1.5 text-shreem-gray hover:text-red-600 rounded"
                          title="Delete color"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Sizes Table */}
      {activeTab === 'sizes' && (
        <div className={`${card} overflow-hidden`}>
          {loading ? (
            <p className="p-8 text-center text-shreem-gray text-sm">Loading sizes…</p>
          ) : sizes.length === 0 ? (
            <p className="p-8 text-center text-shreem-gray text-sm">No sizes found.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-shreem-cream text-xs uppercase tracking-wider text-shreem-gray border-b border-shreem-black/5">
                  <tr>
                    <th className="py-3 px-4">Size Name</th>
                    <th className="py-3 px-4">Canonical Code</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-shreem-black/5">
                  {sizes.map((s) => (
                    <tr key={s.id} className={`hover:bg-shreem-cream/40 ${s.isActive ? '' : 'opacity-60'}`}>
                      <td className="py-3 px-4 font-medium">{s.name}</td>
                      <td className="py-3 px-4 font-mono font-bold text-xs text-indigo-900 bg-indigo-50/80 px-2 py-0.5 rounded w-max inline-block my-2">
                        {s.code}
                      </td>
                      <td className="py-3 px-4">
                        <button
                          onClick={() => handleToggleSizeActive(s)}
                          className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                            s.isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-600'
                          }`}
                        >
                          {s.isActive ? 'Active' : 'Inactive'}
                        </button>
                      </td>
                      <td className="py-3 px-4 text-right space-x-2">
                        <button
                          onClick={() => setEditingSize(s)}
                          className="p-1.5 text-shreem-gray hover:text-shreem-black rounded"
                          title="Edit size"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleDeleteSize(s)}
                          className="p-1.5 text-shreem-gray hover:text-red-600 rounded"
                          title="Delete size"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Edit Color Modal */}
      {editingColor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className={`${card} max-w-md w-full p-6 shadow-xl`}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold">Edit Color ({editingColor.code})</h3>
              <button onClick={() => setEditingColor(null)} className="p-1 text-shreem-gray hover:text-shreem-black">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveColorEdit} className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-shreem-gray uppercase">Color Name</label>
                <input
                  required
                  value={editingColor.name}
                  onChange={(e) => setEditingColor({ ...editingColor, name: e.target.value })}
                  className={`${input} mt-1`}
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-shreem-gray uppercase">Code (Immutable)</label>
                <input
                  disabled
                  value={editingColor.code}
                  className={`${input} mt-1 bg-gray-100 font-mono cursor-not-allowed`}
                />
                <p className="text-[11px] text-shreem-gray mt-1">Codes cannot be changed once established.</p>
              </div>
              <div>
                <label className="text-xs font-semibold text-shreem-gray uppercase">HEX Code</label>
                <div className="flex items-center gap-3 mt-1">
                  <input
                    type="color"
                    value={editingColor.hexCode}
                    onChange={(e) => setEditingColor({ ...editingColor, hexCode: e.target.value })}
                    className="w-10 h-10 rounded border border-shreem-black/15 cursor-pointer p-0.5 bg-white"
                  />
                  <input
                    required
                    value={editingColor.hexCode}
                    onChange={(e) => setEditingColor({ ...editingColor, hexCode: e.target.value })}
                    className={`${input} font-mono`}
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-shreem-black/10">
                <button
                  type="button"
                  onClick={() => setEditingColor(null)}
                  className="px-4 py-2 text-sm text-shreem-gray hover:text-shreem-black"
                >
                  Cancel
                </button>
                <button type="submit" className="btn-primary !px-5 !py-2 text-sm">
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Size Modal */}
      {editingSize && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className={`${card} max-w-md w-full p-6 shadow-xl`}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold">Edit Size ({editingSize.code})</h3>
              <button onClick={() => setEditingSize(null)} className="p-1 text-shreem-gray hover:text-shreem-black">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveSizeEdit} className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-shreem-gray uppercase">Size Name</label>
                <input
                  required
                  value={editingSize.name}
                  onChange={(e) => setEditingSize({ ...editingSize, name: e.target.value })}
                  className={`${input} mt-1`}
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-shreem-gray uppercase">Code (Immutable)</label>
                <input
                  disabled
                  value={editingSize.code}
                  className={`${input} mt-1 bg-gray-100 font-mono cursor-not-allowed`}
                />
                <p className="text-[11px] text-shreem-gray mt-1">Codes cannot be changed once established.</p>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-shreem-black/10">
                <button
                  type="button"
                  onClick={() => setEditingSize(null)}
                  className="px-4 py-2 text-sm text-shreem-gray hover:text-shreem-black"
                >
                  Cancel
                </button>
                <button type="submit" className="btn-primary !px-5 !py-2 text-sm">
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Create Modals */}
      <ColorQuickCreateModal
        isOpen={colorModalOpen}
        onClose={() => setColorModalOpen(false)}
        onCreated={(newColor) => {
          setColors((list) => [...list, newColor].sort((a, b) => a.name.localeCompare(b.name)))
          setSuccess(`Color "${newColor.name}" created successfully.`)
        }}
      />

      <SizeQuickCreateModal
        isOpen={sizeModalOpen}
        onClose={() => setSizeModalOpen(false)}
        onCreated={(newSize) => {
          setSizes((list) => [...list, newSize].sort((a, b) => a.name.localeCompare(b.name)))
          setSuccess(`Size "${newSize.name}" created successfully.`)
        }}
      />
    </div>
  )
}
