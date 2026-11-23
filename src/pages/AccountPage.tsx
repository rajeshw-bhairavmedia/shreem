import { ChevronRight, LogOut, MapPin, Package, Pencil, Plus, Star, Trash2, User } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, NavLink, useNavigate, useParams } from 'react-router-dom'
import type { CustomerAddress, CustomerOrder, OrderStatus, Review } from '../../shared/store'
import AddressFields, { inputClass } from '../components/AddressFields'
import { Stars } from '../components/ProductReviews'
import { site } from '../config/site'
import { useAuth } from '../context/AuthContext'
import { emptyAddress, useAddresses, type AddressInput } from '../lib/addresses'
import { customerDb } from '../lib/supabase'
import { formatPrice } from '../lib/utils'

const SECTIONS = [
  { id: 'profile', label: 'Profile', icon: User, path: '/account' },
  { id: 'addresses', label: 'Addresses', icon: MapPin, path: '/account/addresses' },
  { id: 'orders', label: 'My Orders', icon: Package, path: '/account/orders' },
  { id: 'reviews', label: 'My Reviews', icon: Star, path: '/account/reviews' },
] as const

const card = 'bg-white rounded-xl p-5 sm:p-6'
const date = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

export default function AccountPage() {
  const { enabled, ready, user, signOut, requireAuth } = useAuth()
  const { section = 'profile', orderNumber } = useParams()
  const navigate = useNavigate()

  if (!enabled) {
    return (
      <Shell>
        <p className="text-shreem-gray">Customer accounts are being set up. Please check back soon.</p>
      </Shell>
    )
  }
  if (!ready) return <Shell><p className="text-shreem-gray">Loading…</p></Shell>
  if (!user) {
    return (
      <Shell>
        <div className={`${card} max-w-md`}>
          <h2 className="text-lg font-semibold mb-2">Sign in to your account</h2>
          <p className="text-sm text-shreem-gray mb-6">See your orders, saved addresses and reviews. We&apos;ll email you a one-time code.</p>
          <button onClick={() => requireAuth('to view your account')} className="btn-primary">
            Sign in
          </button>
        </div>
      </Shell>
    )
  }

  const active = orderNumber ? 'orders' : section

  return (
    <Shell>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6 -mt-4">
        <p className="text-sm text-shreem-gray break-all">
          Signed in as <span className="text-shreem-black font-medium">{user.email}</span>
        </p>
        <button
          onClick={async () => {
            await signOut()
            navigate('/')
          }}
          className="inline-flex items-center gap-2 text-sm text-shreem-gray hover:text-shreem-black"
        >
          <LogOut className="w-4 h-4" /> Sign out
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 lg:gap-10">
        <nav aria-label="Account" className="lg:col-span-1 flex lg:flex-col gap-2 overflow-x-auto -mx-4 px-4 lg:mx-0 lg:px-0 pb-1">
          {SECTIONS.map(({ id, label, icon: Icon, path }) => (
            <NavLink
              key={id}
              to={path}
              end
              className={`flex-shrink-0 inline-flex items-center gap-2 px-4 h-11 rounded-full lg:rounded-lg text-sm font-medium transition-colors ${
                active === id ? 'bg-shreem-black text-white' : 'bg-white text-shreem-gray hover:text-shreem-black'
              }`}
            >
              <Icon className="w-4 h-4" /> {label}
            </NavLink>
          ))}
        </nav>

        <div className="lg:col-span-3 min-w-0">
          {active === 'profile' && <ProfileSection />}
          {active === 'addresses' && <AddressesSection />}
          {active === 'orders' && (orderNumber ? <OrderDetail orderNumber={orderNumber} /> : <OrdersSection />)}
          {active === 'reviews' && <ReviewsSection />}
          {!SECTIONS.some((s) => s.id === active) && <p className="text-shreem-gray">Page not found.</p>}
        </div>
      </div>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="pt-24 lg:pt-32 pb-20 px-4 sm:px-6 lg:px-10 min-h-[70vh]">
      <h1 className="section-heading mb-10">My Account</h1>
      {children}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------
function ProfileSection() {
  const { user, profile, saveProfile } = useAuth()
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    setName(profile?.full_name ?? '')
    setPhone(profile?.phone ?? '')
  }, [profile])

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setMsg(null)
    const mobile = phone.replace(/[\s-]/g, '').replace(/^(\+91|91|0)(?=\d{10}$)/, '')
    if (name.trim().length < 2) return setMsg({ ok: false, text: 'Please enter your full name.' })
    if (mobile && !/^[6-9]\d{9}$/.test(mobile)) return setMsg({ ok: false, text: 'Please enter a valid 10-digit mobile number.' })
    setBusy(true)
    try {
      await saveProfile({ full_name: name, phone: mobile || null })
      setMsg({ ok: true, text: 'Profile saved.' })
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Could not save.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save} className={`${card} max-w-2xl`}>
      <h2 className="text-lg font-semibold mb-4">Profile</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="pf-name" className="text-sm font-medium">Full name</label>
          <input id="pf-name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={`${inputClass} mt-1`} />
        </div>
        <div>
          <label htmlFor="pf-phone" className="text-sm font-medium">Mobile number</label>
          <input id="pf-phone" type="tel" inputMode="numeric" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className={`${inputClass} mt-1`} />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="pf-email" className="text-sm font-medium">Email</label>
          <input id="pf-email" value={user?.email ?? ''} readOnly className={`${inputClass} mt-1 bg-shreem-black/5 text-shreem-gray`} />
          <p className="text-[11px] text-shreem-gray mt-1">Verified. You sign in with this email. To change it, contact us at {site.email}.</p>
        </div>
      </div>
      {msg && <p className={`text-sm mt-4 ${msg.ok ? 'text-green-700' : 'text-red-600'}`} role="status">{msg.text}</p>}
      <button type="submit" disabled={busy} className="btn-primary mt-6 disabled:opacity-60">
        {busy ? 'Saving…' : 'Save profile'}
      </button>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------
function AddressesSection() {
  const { profile } = useAuth()
  const { addresses, loading, error, save, remove, setDefault } = useAddresses()
  const [editing, setEditing] = useState<{ id?: string; value: AddressInput } | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const startAdd = () => {
    setMsg(null)
    setEditing({ value: { ...emptyAddress, full_name: profile?.full_name ?? '', phone: profile?.phone ?? '' } })
  }
  const startEdit = (a: CustomerAddress) => {
    setMsg(null)
    const { id, created_at: _created, ...value } = a
    setEditing({ id, value: { ...value, label: value.label ?? '' } })
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!editing) return
    setBusy(true)
    setMsg(null)
    try {
      await save(editing.value, editing.id)
      setMsg({ ok: true, text: editing.id ? 'Address updated.' : 'Address added.' })
      setEditing(null)
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Could not save the address.' })
    } finally {
      setBusy(false)
    }
  }

  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true)
    setMsg(null)
    try {
      await fn()
      setMsg({ ok: true, text: ok })
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Something went wrong.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-3 mb-4">
        <h2 className="text-lg font-semibold">Saved addresses</h2>
        {!editing && (
          <button onClick={startAdd} className="inline-flex items-center gap-1.5 px-4 h-10 rounded-full bg-shreem-black text-white text-sm font-medium">
            <Plus className="w-4 h-4" /> Add address
          </button>
        )}
      </div>

      {msg && <p className={`text-sm mb-4 ${msg.ok ? 'text-green-700' : 'text-red-600'}`} role="status">{msg.text}</p>}
      {error && <p className="text-sm mb-4 text-red-600">{error}</p>}

      {editing && (
        <form onSubmit={submit} className={`${card} mb-6`}>
          <h3 className="font-semibold mb-4">{editing.id ? 'Edit address' : 'New address'}</h3>
          <AddressFields value={editing.value} onChange={(value) => setEditing({ ...editing, value })} idPrefix="book" bookFields />
          <div className="flex gap-3 mt-6">
            <button type="submit" disabled={busy} className="btn-primary disabled:opacity-60">
              {busy ? 'Saving…' : 'Save address'}
            </button>
            <button type="button" onClick={() => setEditing(null)} className="text-sm text-shreem-gray hover:text-shreem-black px-4">
              Cancel
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="text-sm text-shreem-gray">Loading…</p>
      ) : addresses.length === 0 && !editing ? (
        <div className={card}>
          <p className="text-sm text-shreem-gray">No saved addresses yet. Add one to check out faster.</p>
        </div>
      ) : (
        <ul className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {addresses.map((a) => (
            <li key={a.id} className={`${card} flex flex-col`} data-testid="address-card">
              <div className="flex items-center gap-2 mb-2">
                <span className="font-semibold">{a.label || 'Address'}</span>
                {a.is_default && <span className="text-[11px] px-2 py-0.5 rounded-full bg-shreem-gold/20 font-medium">Default</span>}
              </div>
              <p className="text-sm leading-relaxed text-shreem-gray flex-1">
                <span className="text-shreem-black">{a.full_name}</span>
                <br />
                {a.line1}
                {a.line2 && <>, {a.line2}</>}
                <br />
                {a.city}, {a.state} {a.pincode}
                <br />
                {a.phone}
              </p>
              <div className="flex flex-wrap items-center gap-1 mt-4 -ml-2">
                <button onClick={() => startEdit(a)} disabled={busy} className="inline-flex items-center gap-1 px-2 h-9 rounded-lg text-sm hover:bg-shreem-black/5">
                  <Pencil className="w-4 h-4" /> Edit
                </button>
                <button
                  onClick={() => confirm('Delete this address?') && run(() => remove(a.id), 'Address deleted.')}
                  disabled={busy}
                  className="inline-flex items-center gap-1 px-2 h-9 rounded-lg text-sm text-red-600 hover:bg-red-50"
                >
                  <Trash2 className="w-4 h-4" /> Delete
                </button>
                {!a.is_default && (
                  <button onClick={() => run(() => setDefault(a.id), 'Default address updated.')} disabled={busy} className="px-2 h-9 rounded-lg text-sm text-shreem-gray hover:text-shreem-black hover:bg-shreem-black/5">
                    Set as default
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------
const STATUS: Record<OrderStatus, { label: string; tone: string }> = {
  pending_payment: { label: 'Awaiting payment', tone: 'bg-shreem-black/5 text-shreem-gray' },
  paid: { label: 'Confirmed', tone: 'bg-blue-50 text-blue-700' },
  shipped: { label: 'Shipped', tone: 'bg-amber-50 text-amber-700' },
  delivered: { label: 'Delivered', tone: 'bg-green-50 text-green-700' },
  cancelled: { label: 'Cancelled', tone: 'bg-red-50 text-red-700' },
}

function StatusBadge({ status }: { status: OrderStatus }) {
  const s = STATUS[status] ?? STATUS.paid
  return <span className={`text-xs px-2.5 py-1 rounded-full font-medium ${s.tone}`}>{s.label}</span>
}

function useCustomerOrders() {
  const [orders, setOrders] = useState<CustomerOrder[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    const { data, error } = await customerDb.rpc('customer_orders')
    if (error) setError('Could not load your orders. Please try again.')
    else setOrders((data as CustomerOrder[]) ?? [])
  }, [])
  useEffect(() => {
    load()
  }, [load])
  return { orders, error }
}

function OrdersSection() {
  const { orders, error } = useCustomerOrders()
  if (error) return <p className="text-sm text-red-600">{error}</p>
  if (!orders) return <p className="text-sm text-shreem-gray">Loading…</p>
  if (!orders.length) {
    return (
      <div className={card}>
        <h2 className="text-lg font-semibold mb-2">No orders yet</h2>
        <p className="text-sm text-shreem-gray mb-6">When you place an order, it will appear here.</p>
        <Link to="/collections" className="btn-primary">Start shopping</Link>
      </div>
    )
  }
  return (
    <div>
      <h2 className="text-lg font-semibold mb-4">My Orders</h2>
      <ul className="space-y-3">
        {orders.map((o) => (
          <li key={o.id}>
            <Link to={`/account/orders/${o.order_number}`} className={`${card} flex items-center gap-4 hover:shadow-sm transition-shadow`} data-testid="order-row">
              <div className="flex -space-x-3 flex-shrink-0">
                {o.items.slice(0, 3).map((i, n) => (
                  <img key={n} src={i.image || '/hero_fabric.jpg'} alt="" className="w-12 h-14 object-cover rounded border-2 border-white" />
                ))}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{o.order_number}</span>
                  <StatusBadge status={o.status} />
                </div>
                <p className="text-sm text-shreem-gray mt-1 truncate">
                  {date(o.created_at)} · {o.items.reduce((n, i) => n + i.quantity, 0)} item{o.items.reduce((n, i) => n + i.quantity, 0) === 1 ? '' : 's'} · {formatPrice(o.total)}
                </p>
              </div>
              <ChevronRight className="w-5 h-5 text-shreem-gray flex-shrink-0" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

function OrderDetail({ orderNumber }: { orderNumber: string }) {
  const { orders, error } = useCustomerOrders()
  if (error) return <p className="text-sm text-red-600">{error}</p>
  if (!orders) return <p className="text-sm text-shreem-gray">Loading…</p>
  const o = orders.find((x) => x.order_number === orderNumber.toUpperCase())
  if (!o) {
    return (
      <div className={card}>
        <p className="text-sm text-shreem-gray mb-4">We couldn&apos;t find that order on your account.</p>
        <Link to="/account/orders" className="text-sm font-medium underline">Back to My Orders</Link>
      </div>
    )
  }

  const steps = [
    { label: 'Order placed', at: o.created_at },
    { label: 'Payment confirmed', at: o.paid_at },
    { label: 'Shipped', at: o.shipped_at },
    { label: 'Delivered', at: null }, // no delivery date is recorded
  ]
  const reached = o.status === 'delivered' ? 4 : o.status === 'shipped' ? 3 : o.paid_at ? 2 : 1
  const canReview = ['paid', 'shipped', 'delivered'].includes(o.status)

  return (
    <div className="space-y-4">
      <Link to="/account/orders" className="text-sm text-shreem-gray hover:text-shreem-black">← My Orders</Link>
      <div className={`${card} flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <h2 className="text-lg font-semibold">Order {o.order_number}</h2>
          <p className="text-sm text-shreem-gray">Placed on {date(o.created_at)}{o.invoice_number ? ` · Invoice ${o.invoice_number}` : ''}</p>
        </div>
        <StatusBadge status={o.status} />
      </div>

      {o.status !== 'cancelled' ? (
        <ol className={`${card} grid grid-cols-2 sm:grid-cols-4 gap-4`} aria-label="Order progress">
          {steps.map((s, i) => (
            <li key={s.label} className="flex items-start gap-2">
              <span className={`mt-1 w-3 h-3 rounded-full flex-shrink-0 ${i < reached ? 'bg-shreem-gold' : 'bg-shreem-black/10'}`} />
              <span>
                <span className={`block text-sm ${i < reached ? 'font-medium' : 'text-shreem-gray'}`}>{s.label}</span>
                {i < reached && s.at && <span className="block text-xs text-shreem-gray">{date(s.at)}</span>}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className={`${card} text-sm text-red-700`}>This order was cancelled.{o.refunded_amount ? ` ${formatPrice(o.refunded_amount)} has been refunded.` : ''}</p>
      )}

      {o.tracking && (
        <p className={`${card} text-sm`}>
          <span className="font-medium">Tracking:</span> <span className="break-all">{o.tracking}</span>
        </p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
        <div className={`${card} md:col-span-3`}>
          <h3 className="font-semibold mb-3">Items</h3>
          <ul className="divide-y divide-shreem-black/10">
            {o.items.map((i, n) => (
              <li key={n} className="flex gap-3 py-3">
                <img src={i.image || '/hero_fabric.jpg'} alt="" className="w-14 h-16 object-cover rounded flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <Link to={`/product/${i.slug}`} className="text-sm font-medium hover:text-shreem-gold">{i.name}</Link>
                  <p className="text-xs text-shreem-gray">{[i.size, i.color].filter(Boolean).join(' / ')} · Qty {i.quantity}</p>
                  {canReview && (
                    <Link to={`/product/${i.slug}#reviews`} className="text-xs text-shreem-gold hover:underline">Write a review</Link>
                  )}
                </div>
                <span className="text-sm">{formatPrice(i.price * i.quantity)}</span>
              </li>
            ))}
          </ul>
          <div className="space-y-1.5 text-sm border-t border-shreem-black/10 pt-3 mt-1">
            <Row label="Subtotal" value={formatPrice(o.subtotal)} />
            {o.discount > 0 && <Row label={`Discount${o.coupon_code ? ` (${o.coupon_code})` : ''}`} value={`−${formatPrice(o.discount)}`} />}
            <Row label="Shipping" value={o.shipping ? formatPrice(o.shipping) : 'Free'} />
            <Row label="Total paid" value={formatPrice(o.total)} bold />
            {o.refunded_amount > 0 && <Row label="Refunded" value={formatPrice(o.refunded_amount)} />}
          </div>
        </div>
        <div className={`${card} md:col-span-2 text-sm`}>
          <h3 className="font-semibold mb-3">Delivery address</h3>
          <p className="leading-relaxed text-shreem-gray">
            <span className="text-shreem-black">{o.customer_name}</span>
            <br />
            {o.address.line1}
            {o.address.line2 && <>, {o.address.line2}</>}
            <br />
            {o.address.city}, {o.address.state} {o.address.pincode}
            <br />
            {o.customer_phone}
          </p>
          <p className="text-xs text-shreem-gray mt-4">Questions about this order? Email {site.email} with order number {o.order_number}.</p>
        </div>
      </div>
    </div>
  )
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className={`flex justify-between ${bold ? 'font-semibold text-base pt-1' : ''}`}>
      <span className={bold ? '' : 'text-shreem-gray'}>{label}</span>
      <span>{value}</span>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------
type MyReview = Pick<Review, 'id' | 'rating' | 'title' | 'body' | 'status' | 'created_at'> & {
  products: { name: string; slug: string; images: string[] } | null
}

const REVIEW_STATUS: Record<Review['status'], { label: string; tone: string }> = {
  pending: { label: 'Awaiting approval', tone: 'bg-shreem-black/5 text-shreem-gray' },
  approved: { label: 'Published', tone: 'bg-green-50 text-green-700' },
  rejected: { label: 'Not published', tone: 'bg-red-50 text-red-700' },
}

function ReviewsSection() {
  const { user } = useAuth()
  const [reviews, setReviews] = useState<MyReview[] | null>(null)

  useEffect(() => {
    if (!user) return
    customerDb
      .from('reviews')
      .select('id, rating, title, body, status, created_at, products(name, slug, images)')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .then(({ data }) => setReviews((data as unknown as MyReview[]) ?? []))
  }, [user])

  if (!reviews) return <p className="text-sm text-shreem-gray">Loading…</p>
  if (!reviews.length) {
    return (
      <div className={card}>
        <h2 className="text-lg font-semibold mb-2">No reviews yet</h2>
        <p className="text-sm text-shreem-gray">After your order arrives, review it from the product page or from My Orders.</p>
      </div>
    )
  }
  return (
    <div>
      <h2 className="text-lg font-semibold mb-4">My Reviews</h2>
      <ul className="space-y-3">
        {reviews.map((r) => (
          <li key={r.id} className={`${card} flex gap-4`} data-testid="review-row">
            {r.products && <img src={r.products.images[0] || '/hero_fabric.jpg'} alt="" className="w-14 h-16 object-cover rounded flex-shrink-0" />}
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                {r.products ? (
                  <Link to={`/product/${r.products.slug}`} className="font-medium hover:text-shreem-gold">{r.products.name}</Link>
                ) : (
                  <span className="font-medium">Product no longer available</span>
                )}
                <span className={`text-xs px-2.5 py-1 rounded-full font-medium ${REVIEW_STATUS[r.status].tone}`}>{REVIEW_STATUS[r.status].label}</span>
              </div>
              <div className="flex items-center gap-2">
                <Stars rating={r.rating} />
                <span className="text-xs text-shreem-gray">{date(r.created_at)}</span>
              </div>
              {r.title && <p className="text-sm font-semibold mt-2">{r.title}</p>}
              <p className="text-sm text-shreem-gray mt-1 whitespace-pre-line">{r.body}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
