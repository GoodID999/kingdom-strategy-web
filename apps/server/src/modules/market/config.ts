import { listingFee, saleAmounts, type City, type Overview, type Resource } from './contract.ts'

export class MarketError extends Error {}
const band = (base:number)=>({ min:Math.ceil(base/2),base,max:base*2 })
export const market = {
  caravanMax:3, listingSlotMax:5, lifetimeMs:24*3600_000,
  prices: {
    wood:band(3),stone:band(4),iron:band(5),food:band(2),
  } satisfies Overview['prices'],
  eta(city:City, capital:{ x:number|null,y:number|null },speed=0) {
    if (capital.x===null || capital.y===null) throw new MarketError('CITY_HIBERNATED')
    const seconds = 60+15*Math.ceil(Math.hypot(city.coordX-capital.x,city.coordY-capital.y))
    return Math.min(1800,Math.ceil(seconds*100/(100+speed)))
  },
}
export function quote(resource:Resource, quantity:number, price:number, taxPct:number, feePct:number) {
  const band = market.prices[resource]
  if (!band || !Number.isSafeInteger(quantity) || quantity<1 || !Number.isSafeInteger(price) ||
      price<band.min || price>band.max) throw new MarketError('INVALID_REQUEST')
  const subtotal = price*quantity
  if (!Number.isSafeInteger(subtotal)) throw new MarketError('INVALID_REQUEST')
  const { roundedTax,topUp,tax,net } = saleAmounts(BigInt(subtotal),taxPct)
  return { subtotal,roundedTax:Number(roundedTax),sellerCredit:Number(topUp),tax:Number(tax),
    totalPay:subtotal,listingFee:Number(listingFee(BigInt(subtotal),feePct)),sellerNet:Number(net) }
}
