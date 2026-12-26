import type { City, Overview, Resource } from './contract.ts'

export class MarketError extends Error {}
export const market = {
  caravanMax:3, listingSlotMax:5, lifetimeMs:24*3600_000,
  prices: {
    wood:{ min:1,base:3,max:30 },stone:{ min:1,base:4,max:40 },
    iron:{ min:1,base:5,max:50 },food:{ min:1,base:2,max:20 },
  } satisfies Overview['prices'],
  eta(city:City, capital:{ x:number|null,y:number|null },speed=0) {
    if (capital.x===null || capital.y===null) throw new MarketError('CITY_HIBERNATED')
    const seconds = 60+15*Math.ceil(Math.hypot(city.coordX-capital.x,city.coordY-capital.y))
    return Math.ceil(seconds*100/(100+speed))
  },
}
export function quote(resource:Resource, quantity:number, price:number, taxPct:number, feePct:number) {
  const band = market.prices[resource]
  if (!band || !Number.isSafeInteger(quantity) || quantity<1 || !Number.isSafeInteger(price) ||
      price<band.min || price>band.max) throw new MarketError('INVALID_REQUEST')
  const subtotal = price*quantity
  if (!Number.isSafeInteger(subtotal)) throw new MarketError('INVALID_REQUEST')
  const charge = (rate:number) => Number((BigInt(subtotal)*BigInt(rate)+99n)/100n)
  const tax = charge(taxPct), sellerFee = charge(feePct)
  const totalPay = subtotal+tax
  if (!Number.isSafeInteger(totalPay)) throw new MarketError('INVALID_REQUEST')
  return { subtotal,tax,totalPay,sellerFee,sellerNet:subtotal-sellerFee }
}
