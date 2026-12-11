export type Category = 'men' | 'women' | 'occasion'
export type Style = 'casual' | 'formal' | 'traditional'

export interface Product {
  /** URL slug. */
  id: string
  /** Authoritative unique product code (e.g. PRD00001). Generated exclusively on backend. */
  productCode?: string
  name: string
  description: string
  price: number
  originalPrice?: number
  category: Category | ''
  subcategory: Style | ''
  images: string[]
  sizes: string[]
  colors: string[]
  isNew?: boolean
  isBestseller?: boolean
  /** Shown in "Trending Now" on the home page (chosen in /admin). */
  isTrending?: boolean
  isSale?: boolean
  available: boolean
  /** Units in stock per size. Missing when stock isn't tracked (local catalog). */
  stock?: Record<string, number>
  /** Admin-set prices by currency code (e.g. USD). Other currencies are converted from the rupee price. */
  localPrices?: Record<string, LocalPrice>
  /** Normalized product variants configured in product_variants. */
  variants?: ProductVariant[]
}

export interface LocalPrice {
  price: number
  originalPrice?: number
}

export interface CartLine {
  key: string
  productId: string
  variantId?: string
  sku?: string
  name: string
  image: string
  price: number
  size?: string
  color?: string
  quantity: number
}

export interface ColorMaster {
  id: string
  name: string
  code: string
  hexCode: string
  isActive: boolean
  createdAt?: string
  updatedAt?: string
}

export interface SizeMaster {
  id: string
  name: string
  code: string
  isActive: boolean
  createdAt?: string
  updatedAt?: string
}

export interface VariantInventory {
  id?: string
  variantId: string
  quantity: number
  createdAt?: string
  updatedAt?: string
}

export interface ProductVariant {
  id: string
  productId: string
  colorId: string
  sizeId: string
  sku: string
  isActive: boolean
  sortOrder: number
  color?: ColorMaster
  size?: SizeMaster
  inventory?: VariantInventory
  quantity?: number
  createdAt?: string
  updatedAt?: string
}
