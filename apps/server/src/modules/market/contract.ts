export type Resource = 'wood' | 'stone' | 'iron' | 'food'
export type Sort = 'price_asc' | 'price_desc'
export type Intent = { expectedRevision:number } & (
  | { action:'list',resourceType:Resource,quantity:number,unitPrice:number }
  | { action:'buy',orderId:string,quantity:number,expectedUnitPrice:number,expectedTaxRatePct:number }
  | { action:'cancel',orderId:string })
export interface City {
  cityId:string
  cityName:string
  coordX:number
  coordY:number
  isSafeZone:boolean
  ownerGuildName:string|null
  cityTaxRatePct:number
  listingFeeRatePct:number
  noticeStatus:string
}
interface Freight {
  caravanId:string
  resourceType:Resource
  quantity:number
  originLabel:string
  destLabel:string
  departedAtMs:number
  arrivesAtMs:number
  etaSeconds:number
}
export interface Plaza extends City {
  serverTimeMs:number
  caravanAvailable:number
  caravanMax:number
  activeOrderCount:number
  listingSlotUsed:number
  listingSlotMax:number
  inTransitCount:number
  caravans:Freight[]
}
export interface Order {
  orderId:string
  resourceType:Resource
  unitPrice:number
  remainingQty:number
  sellerName:string
  sellerGuildName:string|null
  isMine:boolean
  etaSeconds:number
  expiresAtMs:number
  remainingSeconds:number
}
export interface Overview extends Plaza {
  gold:number
  stock:Record<Resource,number>
  prices:Record<Resource,{ min:number,base:number,max:number }>
  orders:Order[]
  myOrders:Order[]
}
