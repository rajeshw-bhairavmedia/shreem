import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import type { CartLine, Product } from '../types'
import { migrateCartLines } from '../lib/cart-migration'
import { useCatalog } from './CatalogContext'

export { migrateCartLines }

const STORAGE_KEY = 'shreem-cart'
const CART_ID_KEY = 'shreem-cart-id'

/** Identifies this cart for reminder emails; a new one starts after each paid order. */
export function getCartId(): string {
  try {
    let id = localStorage.getItem(CART_ID_KEY)
    if (!id) {
      id = crypto.randomUUID()
      localStorage.setItem(CART_ID_KEY, id)
    }
    return id
  } catch {
    return crypto.randomUUID()
  }
}

export function setCartId(id: string | null) {
  try {
    if (id) localStorage.setItem(CART_ID_KEY, id)
    else localStorage.removeItem(CART_ID_KEY)
  } catch {
    // Storage unavailable.
  }
}

interface CartState {
  lines: CartLine[]
  count: number
  subtotal: number
  isOpen: boolean
  openCart: () => void
  closeCart: () => void
  addLine: (line: Omit<CartLine, 'key'>) => void
  setQuantity: (key: string, quantity: number) => void
  removeLine: (key: string) => void
  clear: () => void
  /** Replaces the cart (used by the reminder email's restore link). */
  replaceLines: (lines: Omit<CartLine, 'key'>[]) => void
  /** Manually trigger legacy cart line migration against provided catalog products. */
  migrateLines: (products: Product[]) => void
}

const CartContext = createContext<CartState | null>(null)

function loadLines(): CartLine[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const lines = raw ? (JSON.parse(raw) as CartLine[]) : []
    if (!Array.isArray(lines)) return []
    return lines.map((l) => ({
      ...l,
      key: l.key || l.variantId || `${l.productId}|${l.size ?? ''}|${l.color ?? ''}`,
    }))
  } catch {
    return []
  }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [lines, setLines] = useState<CartLine[]>(loadLines)
  const [isOpen, setIsOpen] = useState(false)
  const openCart = useCallback(() => setIsOpen(true), [])
  const closeCart = useCallback(() => setIsOpen(false), [])

  let catalogProducts: Product[] = []
  try {
    const catalog = useCatalog()
    catalogProducts = catalog.products
  } catch {
    // Optional if CartProvider is mounted outside CatalogProvider
  }

  // Automatic compatibility migration for persisted cart lines (TD-13 13.4)
  useEffect(() => {
    if (!catalogProducts || catalogProducts.length === 0) return
    setLines((prev) => {
      const { lines: migrated, migrated: hasChanges } = migrateCartLines(prev, catalogProducts)
      return hasChanges ? migrated : prev
    })
  }, [catalogProducts])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(lines))
    } catch {
      // Storage unavailable (private mode); the cart still works for this visit.
    }
  }, [lines])

  const addLine = (line: Omit<CartLine, 'key'>) => {
    const key = line.variantId || `${line.productId}|${line.size ?? ''}|${line.color ?? ''}`
    setLines((prev) => {
      const existing = prev.find(
        (l) => (line.variantId && l.variantId === line.variantId) || l.key === key,
      )
      if (existing) {
        return prev.map((l) =>
          l.key === existing.key ? { ...l, ...line, quantity: l.quantity + line.quantity } : l,
        )
      }
      return [...prev, { ...line, key }]
    })
  }

  const setQuantity = (key: string, quantity: number) =>
    setLines((prev) =>
      quantity < 1
        ? prev.filter((l) => l.key !== key)
        : prev.map((l) => (l.key === key ? { ...l, quantity } : l)),
    )

  const removeLine = (key: string) => setLines((prev) => prev.filter((l) => l.key !== key))
  const clear = useCallback(() => {
    setLines([])
    setCartId(null)
  }, [])
  const replaceLines = useCallback(
    (next: Omit<CartLine, 'key'>[]) =>
      setLines(
        next.map((l) => ({
          ...l,
          key: l.variantId || `${l.productId}|${l.size ?? ''}|${l.color ?? ''}`,
        })),
      ),
    [],
  )

  const migrateLines = useCallback((prods: Product[]) => {
    setLines((prev) => {
      const { lines: migrated, migrated: hasChanges } = migrateCartLines(prev, prods)
      return hasChanges ? migrated : prev
    })
  }, [])

  const count = lines.reduce((n, l) => n + l.quantity, 0)
  const subtotal = lines.reduce((sum, l) => sum + l.price * l.quantity, 0)

  return (
    <CartContext.Provider
      value={{
        lines,
        count,
        subtotal,
        isOpen,
        openCart,
        closeCart,
        addLine,
        setQuantity,
        removeLine,
        clear,
        replaceLines,
        migrateLines,
      }}
    >
      {children}
    </CartContext.Provider>
  )
}

export function useCart() {
  const ctx = useContext(CartContext)
  if (!ctx) throw new Error('useCart must be used inside CartProvider')
  return ctx
}
