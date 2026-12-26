export type Category = 'gold_shop' | 'gem_bundles' | 'healing_expansion'
type Currency = 'gold' | 'gem'
type Wallets = Record<Currency,number>
type Grant = { itemId: string, quantity: number }
type Limit = { purchasedCount: number, limitMax: number | null, remaining: number | null }
export interface ShopItem extends Limit {
  skuId: string
  category: Category
  currency: Currency
  unitPrice: number
  originalPrice: number | null
  discountPercent: number | null
  badgeTag: 'HOT' | 'NEW' | null
  name: string
  description: string
  rarity: string
  iconAssetId: string
  limitType: 'daily' | 'weekly' | 'permanent' | 'none' | 'limited'
  maxPerPurchase: number
  cycleKey: string
  resetAtMs: number | null
  isSoldOut: boolean
  rewards: (Grant & { itemName: string, iconAssetId: string, usageDesc: string })[]
  revision: number
}
export interface Catalog {
  serverTimeMs: number
  catalogRevision: string
  wallets: Wallets
  items: ShopItem[]
}
export interface Purchase {
  skuId: string
  quantity: number
  expectedUnitPrice: number
  expectedCurrency: Currency
  expectedCycleKey: string
}
export interface ShopReceipt {
  receiptId: string
  skuId: string
  quantity: number
  currency: Currency
  totalCost: number
  wallets: Wallets
  itemLimit: Limit
  grantedItems: Grant[]
}
export interface QueueCapacity {
  constructionSlots: number
  constructionUntil: string | null
  marchSlots: number
}
