/**
 * Selling: how a price is split, and the three things asked of PayPal -
 * take a buyer's payment, confirm it, and pay a seller.
 *
 * Buyers pay the site; sellers are paid out afterwards, by a reviewer, from
 * what their sales have earned. Holding the money between the two is what
 * leaves room to refund a sale before its share has left.
 */
import type { Env } from './index'

export const MIN_PRICE_CENTS = 100
export const MAX_PRICE_CENTS = 50_000

const percent = (value: string | undefined, fallback: number): number => {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 && n <= 90 ? n : fallback
}

export const currencyOf = (env: Env): string => (env.CURRENCY || 'USD').toUpperCase()

export const money = (cents: number, currency = 'USD'): string =>
  `${(cents / 100).toFixed(2)} ${currency}`

/**
 * Sales are open only when the site says so (SALES = "on") and has been given
 * PayPal credentials. Otherwise every pack is free: none can be priced, and
 * one that already has a price cannot be bought.
 */
export const salesOpen = (env: Env): boolean => env.SALES === 'on' && !!env.PAYPAL_CLIENT_ID && !!env.PAYPAL_CLIENT_SECRET

/**
 * Splits a sale. The processor's fee comes off first, then the site's
 * commission and any tax held back - both reckoned on the price, not on what
 * is left - and the seller gets the remainder, never less than nothing.
 */
export function splitSale(
  env: Env,
  priceCents: number,
  feeCents: number
): { fee: number; commission: number; tax: number; seller: number } {
  const commission = Math.round((priceCents * percent(env.COMMISSION_PERCENT, 10)) / 100)
  const tax = Math.round((priceCents * percent(env.TAX_PERCENT, 0)) / 100)
  const fee = Math.max(0, Math.min(priceCents, Math.round(feeCents)))
  return { fee, commission, tax, seller: Math.max(0, priceCents - fee - commission - tax) }
}

/** A price typed into a form, as cents. Null when it is not a price. */
export function parsePrice(text: string): number | null {
  const trimmed = text.trim()
  if (!trimmed) return 0
  if (!/^\d{1,5}([.,]\d{1,2})?$/.test(trimmed)) return null
  const cents = Math.round(Number(trimmed.replace(',', '.')) * 100)
  if (cents === 0) return 0
  return cents >= MIN_PRICE_CENTS && cents <= MAX_PRICE_CENTS ? cents : null
}

/* --------------------------------------------------------------- PayPal ---*/

const api = (env: Env): string =>
  env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com'

async function accessToken(env: Env): Promise<string> {
  const res = await fetch(`${api(env)}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`)}`,
      'content-type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials'
  })
  if (!res.ok) throw new Error(`PayPal refused the site's credentials (${res.status})`)
  const token = ((await res.json()) as { access_token?: string }).access_token
  if (!token) throw new Error('PayPal sent no access token')
  return token
}

async function call(env: Env, path: string, body: unknown, requestId: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${api(env)}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await accessToken(env)}`,
      'content-type': 'application/json',
      // PayPal answers a repeated request with the first one's result, so a
      // page reloaded mid-payment cannot charge or pay twice.
      'paypal-request-id': requestId
    },
    body: JSON.stringify(body)
  })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) throw new Error(String(data.message ?? `PayPal replied ${res.status}`))
  return data
}

const amount = (cents: number, currency: string): { currency_code: string; value: string } => ({
  currency_code: currency,
  value: (cents / 100).toFixed(2)
})

/** Opens a payment. Answers with PayPal's order id and where to send the buyer. */
export async function createOrder(
  env: Env,
  purchaseId: string,
  description: string,
  cents: number,
  returnUrl: string,
  cancelUrl: string
): Promise<{ order: string; approve: string }> {
  const data = await call(
    env,
    '/v2/checkout/orders',
    {
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: purchaseId,
          custom_id: purchaseId,
          description: description.slice(0, 120),
          amount: amount(cents, currencyOf(env))
        }
      ],
      payment_source: {
        paypal: {
          experience_context: {
            return_url: returnUrl,
            cancel_url: cancelUrl,
            user_action: 'PAY_NOW',
            shipping_preference: 'NO_SHIPPING'
          }
        }
      }
    },
    `order-${purchaseId}`
  )
  const links = (data.links ?? []) as { rel?: string; href?: string }[]
  const approve = links.find((l) => l.rel === 'payer-action' || l.rel === 'approve')?.href
  if (typeof data.id !== 'string' || !approve) throw new Error('PayPal did not open the payment')
  return { order: data.id, approve }
}

/**
 * Takes the payment the buyer approved. It counts only if PayPal says it is
 * complete, for this purchase, for the full price in the right currency.
 */
export async function captureOrder(
  env: Env,
  order: string,
  purchaseId: string,
  cents: number
): Promise<{ feeCents: number; captureId: string } | string> {
  let data: Record<string, unknown>
  try {
    data = await call(env, `/v2/checkout/orders/${encodeURIComponent(order)}/capture`, {}, `capture-${purchaseId}`)
  } catch (err) {
    return (err as Error).message
  }
  const unit = ((data.purchase_units ?? []) as Record<string, unknown>[])[0] ?? {}
  const capture = (((unit.payments as Record<string, unknown>)?.captures ?? []) as Record<string, unknown>[])[0] ?? {}
  const paid = capture.amount as { currency_code?: string; value?: string } | undefined
  if (data.status !== 'COMPLETED' || capture.status !== 'COMPLETED') return 'The payment was not completed'
  if ((capture.custom_id ?? unit.reference_id) !== purchaseId) return 'That payment was for something else'
  if (paid?.currency_code !== currencyOf(env) || Math.round(Number(paid?.value) * 100) !== cents) {
    return 'The amount paid does not match the price'
  }
  const breakdown = capture.seller_receivable_breakdown as { paypal_fee?: { value?: string } } | undefined
  return {
    feeCents: Math.round(Number(breakdown?.paypal_fee?.value ?? 0) * 100) || 0,
    captureId: typeof capture.id === 'string' ? capture.id : ''
  }
}

/** Gives a buyer their money back in full. Null when PayPal did it, else why not. */
export async function refundCapture(env: Env, captureId: string, purchaseId: string, reason: string): Promise<string | null> {
  try {
    const data = await call(
      env,
      `/v2/payments/captures/${encodeURIComponent(captureId)}/refund`,
      { note_to_payer: reason.slice(0, 255) },
      `refund-${purchaseId}`
    )
    return data.status === 'COMPLETED' || data.status === 'PENDING' ? null : `PayPal answered ${String(data.status ?? 'nothing')}`
  } catch (err) {
    return (err as Error).message
  }
}

/** Sends a seller their earnings. Answers with PayPal's batch id. */
export async function sendPayout(env: Env, payoutId: string, email: string, cents: number): Promise<string> {
  const data = await call(
    env,
    '/v1/payments/payouts',
    {
      sender_batch_header: {
        sender_batch_id: payoutId,
        email_subject: 'Your Hydracast pack sales',
        email_message: 'Earnings from your packs on Hydracast, after fees and commission.'
      },
      items: [
        {
          recipient_type: 'EMAIL',
          receiver: email,
          amount: { currency: currencyOf(env), value: (cents / 100).toFixed(2) },
          note: 'Hydracast pack sales',
          sender_item_id: payoutId
        }
      ]
    },
    `payout-${payoutId}`
  )
  const batch = (data.batch_header as { payout_batch_id?: string } | undefined)?.payout_batch_id
  if (!batch) throw new Error('PayPal did not accept the payout')
  return batch
}
