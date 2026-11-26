import { ArrowLeft, ChevronLeft, ChevronRight, ImagePlus, Palette, Plus, Ruler, Trash2, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { CURRENCIES, currencySymbols, getLiveRates, isCurrency, toInr, type CurrencyCode, type Rates } from '../lib/fx'
import { supabase, type ProductRow } from '../lib/supabase'
import type { Category, ColorMaster, SizeMaster, Style } from '../types'
import {
  createAdminVariant,
  deleteAdminVariant,
  fetchAdminColors,
  fetchAdminSizes,
  fetchAdminVariants,
  setAdminVariantStock,
  updateAdminVariant,
} from './adminApi'
import ColorQuickCreateModal from './ColorQuickCreateModal'
import LocalizedPricesPanel from './LocalizedPricesPanel'
import { card, input } from './shared'
import SizeQuickCreateModal from './SizeQuickCreateModal'

const MAX_IMAGE_MB = 5

const sizePresetCodes: Record<string, string[]> = {
  'XS–XXL': ['XS', 'S', 'M', 'L', 'XL', 'XXL'],
  'S–3XL': ['S', 'M', 'L', 'XL', 'XXL', '3XL'],
  'Free Size': ['FS'],
  'One Size': ['OS'],
}

interface FormState {
  product_code?: string
  name: string
  slug: string
  description: string
  price_currency: CurrencyCode
  price: string
  original_price: string
  category: Category
  style: Style | ''
  images: string[]
  hsn: string
  is_new: boolean
  is_bestseller: boolean
  is_trending: boolean
  is_active: boolean
  sort_order: string
}

interface ConfiguredVariant {
  id?: string
  colorId: string
  sizeId: string
  sku?: string
  quantity: number
  isActive: boolean
  isNew?: boolean
  isDeleted?: boolean
}

const blank: FormState = {
  product_code: '',
  name: '',
  slug: '',
  description: '',
  price_currency: 'INR',
  price: '',
  original_price: '',
  category: 'women',
  style: 'casual',
  images: [],
  hsn: '',
  is_new: true,
  is_bestseller: false,
  is_trending: false,
  is_active: true,
  sort_order: '0',
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const currencyNames: Record<CurrencyCode, string> = {
  INR: 'Indian Rupee',
  USD: 'US Dollar',
  GBP: 'British Pound',
  EUR: 'Euro',
  RUB: 'Russian Ruble',
  AED: 'UAE Dirham',
  CAD: 'Canadian Dollar',
  AUD: 'Australian Dollar',
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`

/** More than zero, with at most 2 decimal places. */
const validAmount = (n: number) => Number.isFinite(n) && n > 0 && Math.abs(Math.round(n * 100) - n * 100) < 1e-6

function fromRow(p: ProductRow): FormState {
  const foreign = isCurrency(p.price_currency) && p.price_currency !== 'INR' && p.entered_price != null
  return {
    product_code: p.product_code ?? '',
    name: p.name,
    slug: p.slug,
    description: p.description,
    price_currency: foreign ? (p.price_currency as CurrencyCode) : 'INR',
    price: String(foreign ? p.entered_price : p.price),
    original_price: foreign
      ? p.entered_original_price != null ? String(p.entered_original_price) : ''
      : p.original_price ? String(p.original_price) : '',
    category: p.category,
    style: p.style ?? '',
    images: p.images,
    hsn: p.hsn ?? '',
    is_new: p.is_new,
    is_bestseller: p.is_bestseller,
    is_trending: p.is_trending,
    is_active: p.is_active,
    sort_order: String(p.sort_order),
  }
}

export default function ProductFormPage() {
  const { id } = useParams()
  const isNew = !id
  const navigate = useNavigate()
  const [form, setForm] = useState<FormState>(blank)
  const [slugTouched, setSlugTouched] = useState(!isNew)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [rates, setRates] = useState<Rates | null>(null)
  const [ratesError, setRatesError] = useState<string | null>(null)
  const [savedInr, setSavedInr] = useState<Pick<ProductRow, 'price' | 'original_price'> | null>(null)

  // Master Data & Normalized Variants state
  const [availableColors, setAvailableColors] = useState<ColorMaster[]>([])
  const [availableSizes, setAvailableSizes] = useState<SizeMaster[]>([])
  const [selectedColorIds, setSelectedColorIds] = useState<string[]>([])
  const [selectedSizeIds, setSelectedSizeIds] = useState<string[]>([])
  const [variants, setVariants] = useState<ConfiguredVariant[]>([])
  const [initialVariantSnapshots, setInitialVariantSnapshots] = useState<Map<string, { qty: number; active: boolean }>>(new Map())

  // New combination selectors
  const [comboColorId, setComboColorId] = useState<string>('')
  const [comboSizeId, setComboSizeId] = useState<string>('')
  const [comboQty, setComboQty] = useState<string>('10')

  // Quick modals
  const [colorModalOpen, setColorModalOpen] = useState(false)
  const [sizeModalOpen, setSizeModalOpen] = useState(false)

  // Live exchange rates for non-rupee pricing
  const foreign = form.price_currency !== 'INR'
  useEffect(() => {
    if (!foreign || rates) return
    let cancelled = false
    setRatesError(null)
    getLiveRates()
      .then((r) => !cancelled && setRates(r))
      .catch(() => !cancelled && setRatesError('Could not load exchange rates. Check your connection, or enter the price in INR.'))
    return () => {
      cancelled = true
    }
  }, [foreign, rates])

  // Load masters and product data
  useEffect(() => {
    let cancelled = false
    async function init() {
      try {
        const [colors, sizes] = await Promise.all([
          fetchAdminColors(),
          fetchAdminSizes(),
        ])
        if (cancelled) return
        setAvailableColors(colors)
        setAvailableSizes(sizes)

        if (colors.length > 0) setComboColorId(colors[0].id)
        if (sizes.length > 0) setComboSizeId(sizes[0].id)

        if (!isNew && id) {
          const { data: prodData, error: prodErr } = await supabase
            .from('products')
            .select('*')
            .eq('id', id)
            .single()

          if (prodErr) throw prodErr
          const prodRow = prodData as ProductRow
          setForm(fromRow(prodRow))
          setSavedInr({ price: prodRow.price, original_price: prodRow.original_price })

          // Load variants
          const existingVariants = await fetchAdminVariants(id)
          if (existingVariants.length > 0) {
            const mapped = existingVariants.map((v) => ({
              id: v.id,
              colorId: v.colorId,
              sizeId: v.sizeId,
              sku: v.sku,
              quantity: v.quantity ?? v.inventory?.quantity ?? 0,
              isActive: v.isActive,
            }))
            setVariants(mapped)
            const snaps = new Map<string, { qty: number; active: boolean }>()
            for (const v of mapped) {
              if (v.id) snaps.set(v.id, { qty: v.quantity, active: v.isActive })
            }
            setInitialVariantSnapshots(snaps)

            setSelectedColorIds(Array.from(new Set(existingVariants.map((v) => v.colorId))))
            setSelectedSizeIds(Array.from(new Set(existingVariants.map((v) => v.sizeId))))
          } else {
            // Backward compatibility: pre-fill combinations from legacy colors and sizes if available
            const matchedColorIds: string[] = []
            for (const cName of prodRow.colors || []) {
              const match = colors.find(
                (c) => c.name.toLowerCase() === cName.toLowerCase() || c.code.toLowerCase() === cName.toLowerCase()
              )
              if (match && !matchedColorIds.includes(match.id)) matchedColorIds.push(match.id)
            }

            const matchedSizeIds: string[] = []
            for (const sName of prodRow.sizes || []) {
              const match = sizes.find(
                (s) => s.code.toLowerCase() === sName.toLowerCase() || s.name.toLowerCase() === sName.toLowerCase()
              )
              if (match && !matchedSizeIds.includes(match.id)) matchedSizeIds.push(match.id)
            }

            setSelectedColorIds(matchedColorIds)
            setSelectedSizeIds(matchedSizeIds)

            // Seed combinations from legacy sizes
            const legacyVariants: ConfiguredVariant[] = []
            const colorIdToUse = matchedColorIds[0] || colors[0]?.id
            if (colorIdToUse) {
              for (const sizeId of matchedSizeIds) {
                const sObj = sizes.find((s) => s.id === sizeId)
                const legacyQty = sObj ? Number(prodRow.stock?.[sObj.code] ?? prodRow.stock?.[sObj.name] ?? 0) : 0
                legacyVariants.push({
                  colorId: colorIdToUse,
                  sizeId,
                  quantity: legacyQty,
                  isActive: true,
                  isNew: true,
                })
              }
            }
            setVariants(legacyVariants)
          }
        }
        setLoaded(true)
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load product data.')
          setLoaded(true)
        }
      }
    }

    init()
    return () => {
      cancelled = true
    }
  }, [id, isNew])

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }))

  const setName = (name: string) =>
    setForm((f) => ({ ...f, name, slug: slugTouched ? f.slug : slugify(name) }))

  const uploadImages = async (files: FileList | null) => {
    if (!files?.length) return
    setUploading(true)
    setError(null)
    const urls: string[] = []
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) continue
      if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
        setError(`${file.name} is larger than ${MAX_IMAGE_MB} MB. Please use a smaller photo.`)
        continue
      }
      const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg'
      const path = `products/${crypto.randomUUID()}.${ext}`
      const { error } = await supabase.storage.from('product-images').upload(path, file, { contentType: file.type })
      if (error) {
        setError(`Upload failed: ${error.message}`)
        continue
      }
      urls.push(supabase.storage.from('product-images').getPublicUrl(path).data.publicUrl)
    }
    setForm((f) => ({ ...f, images: [...f.images, ...urls] }))
    setUploading(false)
  }

  const moveImage = (from: number, to: number) =>
    setForm((f) => {
      const images = [...f.images]
      ;[images[from], images[to]] = [images[to], images[from]]
      return { ...f, images }
    })

  // Color selection toggles
  const toggleColorSelection = (colorId: string) => {
    setSelectedColorIds((prev) =>
      prev.includes(colorId) ? prev.filter((id) => id !== colorId) : [...prev, colorId]
    )
  }

  // Size selection toggles
  const toggleSizeSelection = (sizeId: string) => {
    setSelectedSizeIds((prev) =>
      prev.includes(sizeId) ? prev.filter((id) => id !== sizeId) : [...prev, sizeId]
    )
  }

  const applySizePreset = (presetKey: string) => {
    const codes = sizePresetCodes[presetKey] || []
    const matchingIds = availableSizes.filter((s) => codes.includes(s.code)).map((s) => s.id)
    setSelectedSizeIds(matchingIds)
  }

  // Add individual combination
  const handleAddCombination = (cId = comboColorId, sId = comboSizeId, qty = Number(comboQty) || 0) => {
    if (!cId || !sId) return setError('Please select both a color and a size.')

    const exists = variants.some((v) => !v.isDeleted && v.colorId === cId && v.sizeId === sId)
    if (exists) {
      const col = availableColors.find((c) => c.id === cId)?.name || 'Color'
      const siz = availableSizes.find((s) => s.id === sId)?.name || 'Size'
      return setError(`Combination ${col} / ${siz} is already configured.`)
    }

    setVariants((prev) => [
      ...prev,
      {
        colorId: cId,
        sizeId: sId,
        quantity: Math.max(0, qty),
        isActive: true,
        isNew: true,
      },
    ])
    setError(null)
  }

  // Add all selected combinations
  const handleAddAllSelectedCombinations = () => {
    if (selectedColorIds.length === 0 || selectedSizeIds.length === 0) {
      return setError('Select at least one color and one size above to generate combinations.')
    }

    const newCombos: ConfiguredVariant[] = []
    for (const cId of selectedColorIds) {
      for (const sId of selectedSizeIds) {
        const alreadyExists = variants.some((v) => !v.isDeleted && v.colorId === cId && v.sizeId === sId)
        if (!alreadyExists) {
          newCombos.push({
            colorId: cId,
            sizeId: sId,
            quantity: 10,
            isActive: true,
            isNew: true,
          })
        }
      }
    }

    if (newCombos.length === 0) {
      return setError('All combinations for the selected colors and sizes already exist.')
    }

    setVariants((prev) => [...prev, ...newCombos])
    setError(null)
  }

  const removeVariant = (index: number) => {
    setVariants((prev) =>
      prev.map((v, i) => {
        if (i !== index) return v
        // If it's unsaved, we can filter it out, but marking isDeleted handles both
        return { ...v, isDeleted: true }
      }).filter((v) => !(v.isNew && v.isDeleted))
    )
  }

  const updateVariantQty = (index: number, quantity: number) => {
    setVariants((prev) =>
      prev.map((v, i) => (i === index ? { ...v, quantity: Math.max(0, quantity) } : v))
    )
  }

  const toggleVariantActive = (index: number) => {
    setVariants((prev) =>
      prev.map((v, i) => (i === index ? { ...v, isActive: !v.isActive } : v))
    )
  }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    const currency = form.price_currency
    const enteredPrice = Number(form.price)
    const enteredOriginal = form.original_price ? Number(form.original_price) : null

    if (currency === 'INR') {
      if (!Number.isInteger(enteredPrice) || enteredPrice <= 0) return setError('Price must be a whole number of rupees.')
    } else if (!validAmount(enteredPrice)) {
      return setError('Price must be more than 0, with at most 2 decimal places.')
    }
    if (
      enteredOriginal !== null &&
      (!(currency === 'INR' ? Number.isInteger(enteredOriginal) : validAmount(enteredOriginal)) || enteredOriginal <= enteredPrice)
    ) {
      return setError('"Original price" must be higher than the price (or left empty).')
    }

    // Checkout charges in rupees, so a non-rupee price is converted at today's rate.
    let price = enteredPrice
    let originalPrice = enteredOriginal
    if (currency !== 'INR') {
      let live = rates
      if (!live) {
        try {
          live = await getLiveRates()
          setRates(live)
        } catch {
          return setError('Could not load exchange rates to convert this price to rupees. Please try again.')
        }
      }
      price = toInr(enteredPrice, currency, live)
      originalPrice = enteredOriginal === null ? null : toInr(enteredOriginal, currency, live)
      if (price < 1) return setError('This price is less than ₹1 after conversion.')
      if (originalPrice !== null && originalPrice <= price) {
        return setError('"Original price" is not higher than the price once converted to rupees. Increase it slightly.')
      }
    }

    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(form.slug)) return setError('Web address may only use lowercase letters, numbers and dashes.')

    const activeVariants = variants.filter((v) => !v.isDeleted)
    if (activeVariants.length === 0) {
      return setError('Please configure at least one variant (color/size combination) with stock.')
    }

    // Compile legacy representations for backward compatibility until Phase 9
    const distinctColorNames = Array.from(
      new Set(
        activeVariants
          .map((v) => availableColors.find((c) => c.id === v.colorId)?.name)
          .filter((name): name is string => Boolean(name))
      )
    )
    const distinctSizeCodes = Array.from(
      new Set(
        activeVariants
          .map((v) => availableSizes.find((s) => s.id === v.sizeId)?.code)
          .filter((code): code is string => Boolean(code))
      )
    )
    const legacyStock: Record<string, number> = {}
    for (const v of activeVariants) {
      const s = availableSizes.find((size) => size.id === v.sizeId)?.code
      if (s) {
        legacyStock[s] = (legacyStock[s] || 0) + v.quantity
      }
    }

    setBusy(true)
    try {
      let savedProductId = id

      const productPayload = {
        name: form.name.trim(),
        slug: form.slug,
        description: form.description.trim(),
        price,
        original_price: originalPrice,
        price_currency: currency,
        entered_price: enteredPrice,
        entered_original_price: enteredOriginal,
        category: form.category,
        style: form.category === 'occasion' ? null : form.style || null,
        images: form.images,
        sizes: distinctSizeCodes,
        colors: distinctColorNames,
        stock: legacyStock,
        hsn: form.hsn.trim() || null,
        is_new: form.is_new,
        is_bestseller: form.is_bestseller,
        is_trending: form.is_trending,
        is_active: form.is_active,
        sort_order: Number(form.sort_order) || 0,
      }

      if (isNew) {
        // Trigger set_product_code automatically assigns product_code in backend
        const { data: newProd, error: insertErr } = await supabase
          .from('products')
          .insert(productPayload)
          .select('id, product_code')
          .single()

        if (insertErr) throw insertErr
        savedProductId = newProd.id
      } else {
        const { error: updateErr } = await supabase
          .from('products')
          .update(productPayload)
          .eq('id', id!)

        if (updateErr) throw updateErr
      }

      if (!savedProductId) throw new Error('Could not establish product identity.')

      // Synchronize variants and inventory
      for (let i = 0; i < variants.length; i++) {
        const v = variants[i]

        if (v.isDeleted && v.id) {
          try {
            await deleteAdminVariant(v.id)
          } catch {
            // If referenced by order items or foreign keys, deactivate instead
            await updateAdminVariant(v.id, { isActive: false })
          }
          continue
        }

        if (v.isNew || !v.id) {
          // Create variant via backend
          const createdVariant = await createAdminVariant(savedProductId, v.colorId, v.sizeId, i)
          if (v.quantity > 0) {
            await setAdminVariantStock(createdVariant.id, v.quantity)
          }
        } else {
          // Existing variant: check if stock or status changed
          const snap = initialVariantSnapshots.get(v.id)
          if (!snap || snap.qty !== v.quantity) {
            await setAdminVariantStock(v.id, v.quantity)
          }
          if (!snap || snap.active !== v.isActive) {
            await updateAdminVariant(v.id, { isActive: v.isActive, sortOrder: i })
          }
        }
      }

      navigate('/admin/products')
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save product.'
      if (/duplicate key|unique constraint/i.test(msg)) {
        setError('A product or combination with this identity already exists.')
      } else {
        setError(msg)
      }
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!confirm(`Delete "${form.name}"? This cannot be undone. (Tip: you can hide it instead.)`)) return
    setBusy(true)
    const { error } = await supabase.from('products').delete().eq('id', id!)
    setBusy(false)
    if (error) return setError(error.message)
    navigate('/admin/products')
  }

  if (!loaded) return <p className="text-shreem-gray text-sm">Loading…</p>

  const activeVariants = variants.filter((v) => !v.isDeleted)
  const totalStock = activeVariants.reduce((sum, v) => sum + v.quantity, 0)

  return (
    <form onSubmit={save}>
      <Link to="/admin/products" className="inline-flex items-center text-sm text-shreem-gray hover:text-shreem-black mb-4">
        <ArrowLeft className="w-4 h-4 mr-1" /> Products
      </Link>
      <div className="flex items-center justify-between mb-6 gap-4">
        <div className="flex items-center gap-3 flex-wrap">
          <h1 className="text-2xl font-display font-black tracking-tight">{isNew ? 'Add product' : form.name || 'Edit product'}</h1>
          {!isNew && form.product_code ? (
            <span
              className="text-xs font-mono font-medium px-2.5 py-1 bg-amber-50 text-amber-900 border border-amber-200/80 rounded"
              title="Immutable backend-generated Product Code"
            >
              Code: {form.product_code}
            </span>
          ) : isNew ? (
            <span
              className="text-xs font-mono font-medium px-2.5 py-1 bg-gray-50 text-gray-600 border border-gray-200 rounded"
              title="Product Code will be automatically assigned upon creation"
            >
              Code: Auto-assigned on save
            </span>
          ) : null}
        </div>
        <div className="flex gap-2">
          {!isNew && (
            <button type="button" onClick={remove} disabled={busy} className="p-2.5 rounded-full text-red-600 hover:bg-red-50" title="Delete product">
              <Trash2 className="w-4 h-4" />
            </button>
          )}
          <button type="submit" disabled={busy || uploading} className="btn-primary !px-6 !py-2.5 disabled:opacity-60">
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>

      {error && <p className="mb-4 text-sm text-red-600 bg-white rounded-lg px-4 py-2 border border-red-100">{error}</p>}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          {/* General Information */}
          <section className={`${card} p-6 space-y-4`}>
            <div>
              <label htmlFor="name" className="text-sm font-medium">Product name</label>
              <input id="name" required value={form.name} onChange={(e) => setName(e.target.value)} className={`${input} mt-1`} />
            </div>
            <div>
              <label htmlFor="slug" className="text-sm font-medium">Web address</label>
              <div className="flex items-center mt-1">
                <span className="text-sm text-shreem-gray mr-1">/product/</span>
                <input
                  id="slug"
                  required
                  value={form.slug}
                  onChange={(e) => {
                    setSlugTouched(true)
                    set('slug', slugify(e.target.value))
                  }}
                  className={input}
                />
              </div>
            </div>
            <div>
              <label htmlFor="description" className="text-sm font-medium">Description</label>
              <textarea
                id="description"
                rows={4}
                value={form.description}
                onChange={(e) => set('description', e.target.value)}
                className={`${input} h-auto py-2 mt-1`}
              />
            </div>
          </section>

          {/* Photos */}
          <section className={`${card} p-6`}>
            <h2 className="font-semibold mb-1">Photos</h2>
            <p className="text-xs text-shreem-gray mb-4">The first photo is shown on product cards. JPG or PNG, up to {MAX_IMAGE_MB} MB each.</p>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-3">
              {form.images.map((src, i) => (
                <div key={src} className="relative group aspect-[3/4] rounded-lg overflow-hidden bg-shreem-cream">
                  <img src={src} alt="" className="w-full h-full object-cover" />
                  {i === 0 && <span className="absolute top-1 left-1 text-[10px] px-1.5 py-0.5 rounded bg-shreem-black text-white">Main</span>}
                  <div className="absolute inset-x-0 bottom-0 flex justify-between p-1 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity">
                    <button type="button" disabled={i === 0} onClick={() => moveImage(i, i - 1)} className="p-1 text-white disabled:opacity-30" aria-label="Move left">
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button type="button" onClick={() => set('images', form.images.filter((_, j) => j !== i))} className="p-1 text-white" aria-label="Remove photo">
                      <X className="w-4 h-4" />
                    </button>
                    <button type="button" disabled={i === form.images.length - 1} onClick={() => moveImage(i, i + 1)} className="p-1 text-white disabled:opacity-30" aria-label="Move right">
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
              <label className="aspect-[3/4] rounded-lg border-2 border-dashed border-shreem-black/15 flex flex-col items-center justify-center text-shreem-gray text-xs cursor-pointer hover:border-shreem-gold hover:text-shreem-gold transition-colors">
                <ImagePlus className="w-6 h-6 mb-1" />
                {uploading ? 'Uploading…' : 'Add photos'}
                <input type="file" accept="image/*" multiple className="hidden" disabled={uploading} onChange={(e) => uploadImages(e.target.files)} />
              </label>
            </div>
          </section>

          {/* Normalized Variants & Stock Configuration */}
          <section className={`${card} p-6 space-y-6`}>
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-semibold text-lg">Product Variants & Inventory</h2>
                <p className="text-xs text-shreem-gray mt-0.5">
                  Explicitly configured combinations of Color and Size with authoritative stock and backend SKUs.
                </p>
              </div>
              <div className="text-right">
                <span className="text-xs font-medium px-3 py-1 bg-emerald-50 text-emerald-800 rounded-full border border-emerald-200">
                  {totalStock} units across {activeVariants.length} variants
                </span>
              </div>
            </div>

            {/* Combination builder */}
            <div className="p-4 bg-shreem-cream/60 rounded-xl border border-shreem-black/5 space-y-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-shreem-gray">
                Add Variant Combination
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                <div>
                  <label className="text-xs text-shreem-gray block mb-1">Color</label>
                  <select
                    value={comboColorId}
                    onChange={(e) => setComboColorId(e.target.value)}
                    className={`${input} text-sm`}
                  >
                    {availableColors.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-xs text-shreem-gray block mb-1">Size</label>
                  <select
                    value={comboSizeId}
                    onChange={(e) => setComboSizeId(e.target.value)}
                    className={`${input} text-sm`}
                  >
                    {availableSizes.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-xs text-shreem-gray block mb-1">Initial Stock</label>
                  <input
                    type="number"
                    min="0"
                    value={comboQty}
                    onChange={(e) => setComboQty(e.target.value)}
                    placeholder="Qty"
                    className={`${input} text-sm`}
                  />
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => handleAddCombination()}
                    className="w-full btn-outline text-sm !py-2 justify-center"
                  >
                    + Add Combo
                  </button>
                </div>
              </div>

              {selectedColorIds.length > 0 && selectedSizeIds.length > 0 && (
                <div className="pt-2 border-t border-shreem-black/5 flex items-center justify-between">
                  <span className="text-xs text-shreem-gray">
                    Selected: {selectedColorIds.length} colors × {selectedSizeIds.length} sizes
                  </span>
                  <button
                    type="button"
                    onClick={handleAddAllSelectedCombinations}
                    className="text-xs font-medium text-shreem-gold hover:underline"
                  >
                    Add all combinations from selected colors & sizes
                  </button>
                </div>
              )}
            </div>

            {/* Configured Variants Table */}
            {activeVariants.length === 0 ? (
              <div className="p-8 text-center border-2 border-dashed border-shreem-black/10 rounded-xl">
                <p className="text-sm text-shreem-gray">No variants configured yet.</p>
                <p className="text-xs text-shreem-gray mt-1">
                  Add color and size combinations above to assign SKUs and inventory.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-shreem-cream text-xs uppercase tracking-wider text-shreem-gray border-b border-shreem-black/5">
                    <tr>
                      <th className="py-2.5 px-3">Color</th>
                      <th className="py-2.5 px-3">Size</th>
                      <th className="py-2.5 px-3">Backend SKU</th>
                      <th className="py-2.5 px-3 text-center">Stock</th>
                      <th className="py-2.5 px-3 text-center">Active</th>
                      <th className="py-2.5 px-3 text-right">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-shreem-black/5">
                    {variants.map((v, i) => {
                      if (v.isDeleted) return null
                      const color = availableColors.find((c) => c.id === v.colorId)
                      const size = availableSizes.find((s) => s.id === v.sizeId)

                      // Anticipated SKU preview for new unsaved variants
                      const pCode = form.product_code || 'PRD•••••'
                      const skuDisplay = v.sku || `${pCode}-${color?.code || 'COL'}-${size?.code || 'SIZ'}`

                      return (
                        <tr key={`${v.colorId}-${v.sizeId}`} className={`hover:bg-shreem-cream/30 ${v.isActive ? '' : 'opacity-50'}`}>
                          <td className="py-3 px-3">
                            <div className="flex items-center gap-2">
                              <span
                                className="w-3.5 h-3.5 rounded-full border border-shreem-black/20 shrink-0"
                                style={{ backgroundColor: color?.hexCode || '#ccc' }}
                              />
                              <span className="font-medium text-xs sm:text-sm">{color?.name || 'Unknown'}</span>
                              <span className="font-mono text-[10px] text-shreem-gray bg-shreem-black/5 px-1 py-0.5 rounded">
                                {color?.code}
                              </span>
                            </div>
                          </td>

                          <td className="py-3 px-3">
                            <span className="font-semibold text-xs text-indigo-950 bg-indigo-50 border border-indigo-100 px-2 py-0.5 rounded">
                              {size?.code || size?.name}
                            </span>
                          </td>

                          <td className="py-3 px-3">
                            <span className="font-mono text-xs font-medium text-shreem-black" title="Backend-generated immutable SKU">
                              {skuDisplay}
                            </span>
                            {!v.sku && (
                              <span className="ml-1.5 text-[10px] text-amber-700 bg-amber-50 px-1 py-0.5 rounded">
                                new
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-3 text-center">
                            <input
                              type="number"
                              min="0"
                              value={v.quantity}
                              onChange={(e) => updateVariantQty(i, parseInt(e.target.value) || 0)}
                              className={`${input} w-20 text-center font-mono py-1 text-sm inline-block`}
                            />
                          </td>

                          <td className="py-3 px-3 text-center">
                            <input
                              type="checkbox"
                              checked={v.isActive}
                              onChange={() => toggleVariantActive(i)}
                              className="w-4 h-4 accent-shreem-gold cursor-pointer"
                              title={v.isActive ? 'Active' : 'Inactive'}
                            />
                          </td>

                          <td className="py-3 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => removeVariant(i)}
                              className="p-1.5 text-shreem-gray hover:text-red-600 rounded"
                              title="Remove variant"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <LocalizedPricesPanel productId={id} inrPrice={savedInr?.price} inrOriginal={savedInr?.original_price} />
        </div>

        {/* Right Sidebar: Attributes and Pricing */}
        <div className="space-y-6">
          {/* Pricing */}
          <section className={`${card} p-6 space-y-4`}>
            <div>
              <label htmlFor="price_currency" className="text-sm font-medium">Currency</label>
              <select
                id="price_currency"
                value={form.price_currency}
                onChange={(e) => set('price_currency', e.target.value as CurrencyCode)}
                className={`${input} mt-1`}
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c} ({currencySymbols[c]}) · {currencyNames[c]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="price" className="text-sm font-medium">Price ({currencySymbols[form.price_currency]})</label>
              <input
                id="price"
                type="number"
                min={foreign ? 0.01 : 1}
                step={foreign ? 0.01 : 1}
                required
                value={form.price}
                onChange={(e) => set('price', e.target.value)}
                className={`${input} mt-1`}
              />
              {foreign && rates && Number(form.price) > 0 && (
                <p className="text-xs text-shreem-gray mt-1">≈ {rupees(toInr(Number(form.price), form.price_currency, rates))} at today&apos;s rate</p>
              )}
            </div>
            <div>
              <label htmlFor="original_price" className="text-sm font-medium">Original price ({currencySymbols[form.price_currency]})</label>
              <input
                id="original_price"
                type="number"
                min={foreign ? 0.01 : 1}
                step={foreign ? 0.01 : 1}
                value={form.original_price}
                onChange={(e) => set('original_price', e.target.value)}
                className={`${input} mt-1`}
              />
              {foreign && rates && Number(form.original_price) > 0 && (
                <p className="text-xs text-shreem-gray mt-1">≈ {rupees(toInr(Number(form.original_price), form.price_currency, rates))} at today&apos;s rate</p>
              )}
              <p className="text-xs text-shreem-gray mt-1">Optional. Fill in to show a sale with % off.</p>
            </div>
            {foreign && (
              <p className="text-xs text-shreem-gray bg-shreem-cream rounded-lg px-3 py-2">
                {rates
                  ? `1 ${form.price_currency} = ${rupees(Math.round((1 / rates[form.price_currency]) * 100) / 100)}. `
                  : (ratesError ?? 'Loading exchange rate… ')}
                Customers pay in rupees, so the price is converted to INR when you save. Re-save to update it to a newer rate.
              </p>
            )}
          </section>

          {/* Color & Size Master Selections */}
          <section className={`${card} p-6 space-y-5`}>
            {/* Color Master Selection */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-sm font-semibold flex items-center gap-1.5">
                  <Palette className="w-4 h-4 text-shreem-gold" /> Colors (Color Master)
                </label>
                <button
                  type="button"
                  onClick={() => setColorModalOpen(true)}
                  className="text-xs text-shreem-gold font-medium hover:underline flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> New Color
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto p-1.5 border border-shreem-black/10 rounded-lg bg-shreem-cream/20">
                {availableColors.map((c) => {
                  const selected = selectedColorIds.includes(c.id)
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => toggleColorSelection(c.id)}
                      className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors ${
                        selected
                          ? 'border-shreem-black bg-shreem-black text-white'
                          : 'border-shreem-black/15 bg-white text-shreem-black/80 hover:border-shreem-black/40'
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full border border-black/10"
                        style={{ backgroundColor: c.hexCode }}
                      />
                      <span>{c.name}</span>
                      <span className="font-mono text-[10px] opacity-75">{c.code}</span>
                    </button>
                  )
                })}
              </div>
              <p className="text-[11px] text-shreem-gray mt-1">
                Click to select applicable colors. Use &quot;+ New Color&quot; if missing from Master.
              </p>
            </div>

            {/* Size Master Selection */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-sm font-semibold flex items-center gap-1.5">
                  <Ruler className="w-4 h-4 text-shreem-gold" /> Sizes (Size Master)
                </label>
                <button
                  type="button"
                  onClick={() => setSizeModalOpen(true)}
                  className="text-xs text-shreem-gold font-medium hover:underline flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> New Size
                </button>
              </div>

              {/* Presets */}
              <div className="flex flex-wrap gap-1 mb-2">
                {Object.keys(sizePresetCodes).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => applySizePreset(preset)}
                    className="px-2 py-0.5 rounded text-[11px] font-medium bg-shreem-black/5 hover:bg-shreem-black/10 text-shreem-black"
                  >
                    {preset}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto p-1.5 border border-shreem-black/10 rounded-lg bg-shreem-cream/20">
                {availableSizes.map((s) => {
                  const selected = selectedSizeIds.includes(s.id)
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => toggleSizeSelection(s.id)}
                      className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors ${
                        selected
                          ? 'border-indigo-900 bg-indigo-900 text-white'
                          : 'border-shreem-black/15 bg-white text-shreem-black/80 hover:border-shreem-black/40'
                      }`}
                    >
                      {s.code}
                    </button>
                  )
                })}
              </div>
              <p className="text-[11px] text-shreem-gray mt-1">
                Canonical sizes from Size Master. FS and OS remain strictly distinct.
              </p>
            </div>
          </section>

          {/* Categorization & Metadata */}
          <section className={`${card} p-6 space-y-4`}>
            <div>
              <label htmlFor="category" className="text-sm font-medium">Category</label>
              <select id="category" value={form.category} onChange={(e) => set('category', e.target.value as Category)} className={`${input} mt-1`}>
                <option value="men">Men</option>
                <option value="women">Women</option>
                <option value="occasion">Occasion Wear</option>
              </select>
            </div>
            {form.category !== 'occasion' && (
              <div>
                <label htmlFor="style" className="text-sm font-medium">Style</label>
                <select id="style" value={form.style} onChange={(e) => set('style', e.target.value as Style | '')} className={`${input} mt-1`}>
                  <option value="casual">Casual</option>
                  <option value="formal">Formal</option>
                  <option value="traditional">Traditional</option>
                </select>
              </div>
            )}
            <div>
              <label htmlFor="hsn" className="text-sm font-medium">HSN code</label>
              <input id="hsn" value={form.hsn} onChange={(e) => set('hsn', e.target.value.replace(/\D/g, '').slice(0, 8))} placeholder="e.g. 6204" inputMode="numeric" className={`${input} mt-1`} />
              <p className="text-xs text-shreem-gray mt-1">Printed on GST invoices. Ask your CA for the right code.</p>
            </div>
          </section>

          {/* Store Visibility and Flags */}
          <section className={`${card} p-6 space-y-3 text-sm`}>
            {(
              [
                ['is_active', 'Visible in store'],
                ['is_new', 'New arrival'],
                ['is_bestseller', 'Bestseller (badge + Bestsellers filter)'],
                ['is_trending', 'Trending Now (home page)'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-3 cursor-pointer">
                <input type="checkbox" checked={form[key]} onChange={(e) => set(key, e.target.checked)} className="w-4 h-4 accent-shreem-gold" />
                {label}
              </label>
            ))}
            <div className="pt-2">
              <label htmlFor="sort_order" className="text-sm font-medium">Display order</label>
              <input id="sort_order" type="number" value={form.sort_order} onChange={(e) => set('sort_order', e.target.value)} className={`${input} mt-1`} />
              <p className="text-xs text-shreem-gray mt-1">Lower numbers appear first.</p>
            </div>
          </section>
        </div>
      </div>

      {/* Save Button */}
      <div className="flex items-center justify-end gap-4 mt-8 pt-6 border-t border-shreem-black/10">
        {error && <p className="text-sm text-red-600 mr-auto">{error}</p>}
        <Link to="/admin/products" className="text-sm text-shreem-gray hover:text-shreem-black">Cancel</Link>
        <button type="submit" disabled={busy || uploading} className="btn-primary !px-8 !py-2.5 disabled:opacity-60">
          {busy ? 'Saving…' : uploading ? 'Uploading photos…' : 'Save product'}
        </button>
      </div>

      {/* Quick Modals */}
      <ColorQuickCreateModal
        isOpen={colorModalOpen}
        onClose={() => setColorModalOpen(false)}
        onCreated={(newColor) => {
          setAvailableColors((prev) => [...prev, newColor].sort((a, b) => a.name.localeCompare(b.name)))
          setSelectedColorIds((prev) => [...prev, newColor.id])
          setComboColorId(newColor.id)
        }}
      />

      <SizeQuickCreateModal
        isOpen={sizeModalOpen}
        onClose={() => setSizeModalOpen(false)}
        onCreated={(newSize) => {
          setAvailableSizes((prev) => [...prev, newSize].sort((a, b) => a.name.localeCompare(b.name)))
          setSelectedSizeIds((prev) => [...prev, newSize.id])
          setComboSizeId(newSize.id)
        }}
      />
    </form>
  )
}
