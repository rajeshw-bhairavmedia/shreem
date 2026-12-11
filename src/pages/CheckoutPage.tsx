import { Check, Lock, Plus } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import AddressFields from '../components/AddressFields'
import { site } from '../config/site'
import { useAuth } from '../context/AuthContext'
import { getCartId, useCart } from '../context/CartContext'
import { useCatalog } from '../context/CatalogContext'
import { ApiError, apiPost } from '../lib/api'
import { clearCheckoutAttempt, getOrCreateCheckoutAttempt } from '../lib/checkout-attempt'
import { shippingFor, usePricing } from '../lib/pricing'
import { loadRazorpay, openRazorpay, type RazorpayResponse } from '../lib/razorpay'
import { supabaseEnabled } from '../lib/supabase'
import { useCurrency } from '../context/CurrencyContext'
import { cleanAddress, emptyAddress, useAddresses, type AddressInput } from '../lib/addresses'
import { formatPrice as formatInr } from '../lib/utils'

// Last details typed at checkout on this device, used to pre-fill a new address.
const DETAILS_KEY = 'shreem-checkout-details'

function loadLastAddress(): AddressInput {
  try {
    const d = JSON.parse(localStorage.getItem(DETAILS_KEY) ?? '{}')
    return {
      ...emptyAddress,
      full_name: d.name ?? '',
      phone: d.phone ?? '',
      line1: d.line1 ?? '',
      line2: d.line2 ?? '',
      city: d.city ?? '',
      state: d.state ?? '',
      pincode: d.pincode ?? '',
    }
  } catch {
    return emptyAddress
  }
}

const inputClass =
  'w-full h-12 px-4 rounded-lg border border-shreem-black/10 bg-white text-sm focus:outline-none focus:border-shreem-gold transition-colors'

export default function CheckoutPage() {
  const { config: pricing } = usePricing()
  const { lines, subtotal, clear } = useCart()
  const { formatPrice, formatAmount, productPrice, converted, country } = useCurrency()
  const { getProduct } = useCatalog()
  const { ready, user, profile, requireAuth, authPost, saveProfile } = useAuth()
  const { addresses, loading: addressesLoading, save: saveAddress } = useAddresses()
  // A saved address id, or 'new' for the form.
  const [selected, setSelected] = useState<string>('new')
  const [newAddress, setNewAddress] = useState<AddressInput>(loadLastAddress)
  const [saveNew, setSaveNew] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [couponInput, setCouponInput] = useState('')
  const [coupon, setCoupon] = useState<{ code: string; discount: number } | null>(null)
  const [couponError, setCouponError] = useState<string | null>(null)
  const [applying, setApplying] = useState(false)
  const navigate = useNavigate()

  // Start with the default saved address; a new customer starts with the form.
  useEffect(() => {
    if (addressesLoading) return
    setSelected((cur) => (cur !== 'new' && addresses.some((a) => a.id === cur) ? cur : (addresses[0]?.id ?? 'new')))
  }, [addresses, addressesLoading])

  // Pre-fill a new address with the account's name and mobile.
  useEffect(() => {
    if (!profile) return
    setNewAddress((a) => ({ ...a, full_name: a.full_name || profile.full_name || '', phone: a.phone || profile.phone || '' }))
  }, [profile])

  const chosen = selected === 'new' ? null : (addresses.find((a) => a.id === selected) ?? null)
  const shipTo: AddressInput = chosen ?? newAddress
  const email = user?.email ?? ''

  // Save the cart once we have an email, so the shopper can get one reminder if they don't pay.
  useEffect(() => {
    if (!supabaseEnabled || !lines.length || !email) return
    const t = setTimeout(() => {
      apiPost('/api/cart-reminder', {
        id: getCartId(),
        email,
        name: shipTo.full_name,
        items: lines.map((l) => ({
          slug: l.productId,
          size: l.size ?? '',
          color: l.color ?? '',
          quantity: l.quantity,
          variantId: l.variantId,
        })),
      }).catch(() => {})
    }, 1500)
    return () => clearTimeout(t)
  }, [email, shipTo.full_name, lines])

  if (!supabaseEnabled) {
    return (
      <div className="min-h-[60vh] pt-32 pb-20 px-4 text-center">
        <h1 className="section-heading mb-4">Checkout</h1>
        <p className="section-subheading mb-8">Online payments are being set up. Please check back soon.</p>
        <Link to="/collections" className="btn-primary">
          Continue Shopping
        </Link>
      </div>
    )
  }

  if (!ready) return <div className="min-h-[60vh] pt-32 pb-20 px-4 text-center text-shreem-gray">Loading…</div>

  if (!user) {
    return (
      <div className="min-h-[60vh] pt-32 pb-20 px-4 flex flex-col items-center text-center">
        <h1 className="section-heading mb-4">Checkout</h1>
        <p className="section-subheading max-w-md mb-8">
          Sign in with your email to check out. We&apos;ll send you a one-time code. New customers get an account automatically.
        </p>
        <button onClick={() => requireAuth('to check out')} className="btn-gold">
          Sign in to check out
        </button>
        <Link to="/collections" className="text-sm text-shreem-gray hover:text-shreem-black mt-6">
          Continue shopping
        </Link>
      </div>
    )
  }

  const items = lines.map((l) => ({
    slug: l.productId,
    size: l.size ?? '',
    color: l.color ?? '',
    quantity: l.quantity,
    variantId: l.variantId,
  }))
  const discount = coupon?.discount ?? 0
  const shipping = shippingFor(subtotal - discount, pricing)
  const total = subtotal - discount + shipping
  // Summary in the shopper's currency (admin-set prices where available); payment is in rupees.
  const unitAmount = (l: (typeof lines)[number]) => productPrice(getProduct(l.productId) ?? { price: l.price }).price
  const shownSubtotal = lines.reduce((sum, l) => sum + unitAmount(l) * l.quantity, 0)
  const shownTotal = shownSubtotal - productPrice({ price: discount }).price + productPrice({ price: shipping }).price

  const applyCoupon = async () => {
    if (!couponInput.trim()) return
    setApplying(true)
    setCouponError(null)
    try {
      setCoupon(await apiPost<{ code: string; discount: number }>('/api/apply-coupon', { code: couponInput, items }))
    } catch (err) {
      setCoupon(null)
      setCouponError(err instanceof Error ? err.message : 'Could not apply this coupon.')
    } finally {
      setApplying(false)
    }
  }

  const pay = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setNotice(null)
    const { value: address, error: invalid } = cleanAddress(shipTo)
    if (invalid) return setError(invalid)
    const details = {
      name: address.full_name,
      email,
      phone: address.phone,
      line1: address.line1,
      line2: address.line2,
      city: address.city,
      state: address.state,
      pincode: address.pincode,
    }
    setBusy(true)
    try {
      localStorage.setItem(DETAILS_KEY, JSON.stringify({ ...details, email: undefined }))
    } catch {
      // Not critical.
    }
    // Remember a new address and fill in a missing profile; neither may block payment.
    if (!chosen && saveNew) {
      try {
        const saved = await saveAddress(address)
        setSelected(saved.id)
      } catch (err) {
        console.warn('Could not save address:', err)
      }
    }
    if (!profile?.full_name) saveProfile({ full_name: address.full_name, phone: profile?.phone || address.phone }).catch(() => {})
    try {
      await loadRazorpay()
      const attempt = getOrCreateCheckoutAttempt({
        items,
        couponCode: coupon?.code ?? null,
        address,
      })
      const order = await authPost<{
        orderNumber: string
        razorpayOrderId: string
        amount: number
        currency: string
        keyId: string
      }>('/api/create-order', {
        idempotencyKey: attempt.key,
        items,
        customer: details,
        couponCode: coupon?.code,
      })

      const onPaid = async (response: RazorpayResponse) => {
        try {
          const verified = await authPost<{
            orderNumber: string
            email: string
            outcome?: string
            paymentState?: string
            fulfillmentState?: string
            inventoryState?: string
            requiresReview?: boolean
            retryable?: boolean
            message?: string
          }>('/api/verify-payment', response)

          if (verified.outcome === 'pending' || verified.outcome === 'authorized') {
            setBusy(false)
            setNotice(
              verified.message ??
                `Payment confirmation for order ${verified.orderNumber} is pending. Please check My Orders shortly before trying again.`,
            )
            return
          }

          clearCheckoutAttempt()
          clear()
          setBusy(false)
          navigate(`/order-confirmed?order=${verified.orderNumber}`, {
            replace: true,
            state: {
              email: verified.email,
              outcome: verified.outcome,
              paymentState: verified.paymentState,
              fulfillmentState: verified.fulfillmentState,
              inventoryState: verified.inventoryState,
              requiresReview: verified.requiresReview,
            },
          })
        } catch (err) {
          setBusy(false)
          setError(
            `${err instanceof Error ? err.message : 'We could not confirm your payment right now.'} Your order number is ${order.orderNumber}.`,
          )
        }
      }

      openRazorpay(
        {
          key: order.keyId,
          amount: order.amount,
          currency: order.currency,
          order_id: order.razorpayOrderId,
          name: site.name,
          description: `Order ${order.orderNumber}`,
          image: `${window.location.origin}/favicon.png`,
          prefill: { name: details.name, email: details.email, contact: details.phone },
          notes: { order_number: order.orderNumber },
          theme: { color: '#D4A24A' },
          handler: onPaid,
          modal: {
            ondismiss: () => {
              setBusy(false)
              setError('Payment was cancelled. You can try again whenever you are ready.')
            },
          },
        },
        (message) => {
          setBusy(false)
          setError(`Payment failed: ${message}`)
        },
      )
    } catch (err) {
      if (err instanceof ApiError && err.retryWithNewKey) {
        clearCheckoutAttempt()
      }
      setBusy(false)
      setError(err instanceof Error ? err.message : 'Could not start payment.')
    }
  }

  if (lines.length === 0) {
    return (
      <div className="min-h-[60vh] pt-32 pb-20 px-4 text-center">
        <h1 className="section-heading mb-4">Checkout</h1>
        <p className="section-subheading mb-8">Your cart is empty.</p>
        <Link to="/collections" className="btn-primary">
          Shop the Collection
        </Link>
      </div>
    )
  }

  return (
    <div className="pt-24 lg:pt-32 pb-20 px-4 sm:px-6 lg:px-10">
      <h1 className="section-heading mb-10">Checkout</h1>
      <form onSubmit={pay} className="grid grid-cols-1 lg:grid-cols-5 gap-10 lg:gap-16">
        <div className="lg:col-span-3 space-y-8">
          <section>
            <h2 className="text-lg font-semibold mb-4">Contact</h2>
            <div className="bg-white rounded-xl p-4 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-medium break-all">{email}</p>
                <p className="text-[11px] text-shreem-gray mt-0.5">
                  Order updates go to this verified email. If you don&apos;t finish your order, we&apos;ll email you one reminder about your cart.
                </p>
              </div>
              <Link to="/account" className="text-xs text-shreem-gray underline hover:text-shreem-black">My account</Link>
            </div>
          </section>

          <section>
            <h2 className="text-lg font-semibold mb-4">Delivery address</h2>
            {addresses.length > 0 && (
              <div role="radiogroup" aria-label="Saved addresses" className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
                {addresses.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    role="radio"
                    aria-checked={selected === a.id}
                    onClick={() => setSelected(a.id)}
                    className={`relative text-left rounded-xl border-2 p-4 bg-white transition-colors ${
                      selected === a.id ? 'border-shreem-black' : 'border-transparent hover:border-shreem-black/20'
                    }`}
                  >
                    {selected === a.id && <Check className="absolute top-3 right-3 w-4 h-4" />}
                    <span className="flex items-center gap-2 text-sm font-semibold pr-6">
                      {a.label || a.full_name}
                      {a.is_default && <span className="text-[10px] px-2 py-0.5 rounded-full bg-shreem-gold/20 font-medium">Default</span>}
                    </span>
                    <span className="block text-xs text-shreem-gray mt-1 leading-relaxed">
                      {a.label && <>{a.full_name}, </>}
                      {a.line1}
                      {a.line2 && <>, {a.line2}</>}, {a.city}, {a.state} {a.pincode} · {a.phone}
                    </span>
                  </button>
                ))}
                <button
                  type="button"
                  role="radio"
                  aria-checked={selected === 'new'}
                  onClick={() => setSelected('new')}
                  className={`flex items-center justify-center gap-2 rounded-xl border-2 border-dashed p-4 text-sm font-medium transition-colors ${
                    selected === 'new' ? 'border-shreem-black bg-white' : 'border-shreem-black/20 hover:border-shreem-black/40'
                  }`}
                >
                  <Plus className="w-4 h-4" /> Deliver to a new address
                </button>
              </div>
            )}
            {selected === 'new' && (
              <>
                <AddressFields value={newAddress} onChange={setNewAddress} idPrefix="ship" />
                <label className="inline-flex items-center gap-2 text-sm mt-4">
                  <input type="checkbox" checked={saveNew} onChange={(e) => setSaveNew(e.target.checked)} className="w-4 h-4 accent-shreem-black" />
                  Save this address to my account
                </label>
              </>
            )}
          </section>
        </div>

        <aside className="lg:col-span-2">
          <div className="bg-white rounded-xl p-6 shadow-sm lg:sticky lg:top-28">
            <h2 className="text-lg font-semibold mb-4">Order summary</h2>
            <ul className="divide-y divide-shreem-black/10 mb-4">
              {lines.map((l) => (
                <li key={l.key} className="flex gap-3 py-3">
                  <div className="relative w-14 h-16 flex-shrink-0 rounded overflow-hidden bg-shreem-cream">
                    <img src={l.image} alt="" className="w-full h-full object-cover" />
                    <span className="absolute -top-0 -right-0 min-w-5 h-5 px-1 rounded-bl bg-shreem-black text-white text-[10px] flex items-center justify-center">
                      {l.quantity}
                    </span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium">{l.name}</p>
                    <p className="text-xs text-shreem-gray">{[l.size, l.color].filter(Boolean).join(' / ')}</p>
                  </div>
                  <span className="text-sm">{formatAmount(unitAmount(l) * l.quantity)}</span>
                </li>
              ))}
            </ul>
            {!coupon && (
              <div className="border-t border-shreem-black/10 pt-4 mb-4">
                <div className="flex gap-2">
                  <input
                    value={couponInput}
                    onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        applyCoupon()
                      }
                    }}
                    placeholder="Coupon code"
                    aria-label="Coupon code"
                    className={`${inputClass} h-10 uppercase`}
                  />
                  <button
                    type="button"
                    onClick={applyCoupon}
                    disabled={applying || !couponInput.trim()}
                    className="px-4 h-10 rounded-lg bg-shreem-black text-white text-sm font-medium disabled:opacity-40"
                  >
                    {applying ? '…' : 'Apply'}
                  </button>
                </div>
                {couponError && <p className="text-xs text-red-600 mt-2">{couponError}</p>}
              </div>
            )}
            <div className="space-y-2 text-sm border-t border-shreem-black/10 pt-4">
              <div className="flex justify-between">
                <span className="text-shreem-gray">Subtotal</span>
                <span>{formatAmount(shownSubtotal)}</span>
              </div>
              {coupon && (
                <div className="flex justify-between text-green-700">
                  <span>
                    Discount ({coupon.code}){' '}
                    <button type="button" onClick={() => setCoupon(null)} className="text-xs underline text-shreem-gray ml-1">
                      remove
                    </button>
                  </span>
                  <span>−{formatPrice(coupon.discount)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-shreem-gray">Shipping</span>
                <span>{shipping ? formatPrice(shipping) : 'Free'}</span>
              </div>
              <div className="flex justify-between text-base font-semibold pt-2">
                <span>Total</span>
                <span>{formatAmount(shownTotal)}</span>
              </div>
            </div>

            {notice && <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3 mt-4">{notice}</p>}
            {error && <p className="text-sm text-red-600 mt-4">{error}</p>}

            <button type="submit" disabled={busy} className="w-full btn-gold gap-2 mt-6 disabled:opacity-60">
              <Lock className="w-4 h-4" />
              {busy ? 'Processing…' : `Pay ${formatInr(total)}`}
            </button>
            {converted && (
              <p className="text-xs text-shreem-gray mt-3">
                Prices in {country.currency} are approximate, converted at today&apos;s exchange rate. Your payment is charged
                in Indian Rupees: <span className="font-medium text-shreem-black">{formatInr(total)}</span>. Your bank may
                apply its own conversion rate.
              </p>
            )}
            <p className="text-xs text-shreem-gray text-center mt-3">
              Secure payment by Razorpay · UPI, cards, netbanking, wallets
            </p>
          </div>
        </aside>
      </form>
    </div>
  )
}
