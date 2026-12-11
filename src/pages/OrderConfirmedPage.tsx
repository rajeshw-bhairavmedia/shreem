import { CheckCircle2, Clock } from 'lucide-react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { site } from '../config/site'
import { supabaseEnabled } from '../lib/supabase'
import { openWhatsApp } from '../lib/utils'

interface OrderConfirmedState {
  email?: string
  outcome?: string
  paymentState?: string
  fulfillmentState?: string
  inventoryState?: string
  requiresReview?: boolean
}

export default function OrderConfirmedPage() {
  const [params] = useSearchParams()
  const { state } = useLocation() as { state: OrderConfirmedState | null }
  const orderNumber = params.get('order')

  const needsReview = Boolean(state?.requiresReview) || state?.outcome === 'captured_needs_review' || state?.outcome === 'duplicate_capture'
  const awaitingFinalization = !needsReview && state?.fulfillmentState === 'awaiting_finalization'
  const isFulfillmentConfirmed =
    !needsReview &&
    (state?.fulfillmentState === 'allocated' ||
      state?.fulfillmentState === 'shipped' ||
      state?.fulfillmentState === 'delivered')

  return (
    <div className="min-h-[70vh] pt-32 pb-20 px-4 flex flex-col items-center justify-center text-center">
      {needsReview ? (
        <Clock className="w-16 h-16 text-shreem-gold mb-6" />
      ) : (
        <CheckCircle2 className="w-16 h-16 text-shreem-gold mb-6" />
      )}
      <h1 className="section-heading mb-4">
        {isFulfillmentConfirmed ? 'Thank You!' : 'Payment Received'}
      </h1>
      <p className="section-subheading max-w-xl mb-2">
        {needsReview ? (
          <>
            Payment has been received for order {orderNumber && <strong className="text-shreem-black">{orderNumber}</strong>}.
            Our team is reviewing your order and will confirm fulfillment shortly.
          </>
        ) : awaitingFinalization ? (
          <>
            Payment has been received for order {orderNumber && <strong className="text-shreem-black">{orderNumber}</strong>}.
            Your order is being confirmed.
          </>
        ) : isFulfillmentConfirmed ? (
          <>
            Your order {orderNumber && <strong className="text-shreem-black">{orderNumber}</strong>} is confirmed and
            payment has been received.
          </>
        ) : (
          <>
            Payment has been received for order {orderNumber && <strong className="text-shreem-black">{orderNumber}</strong>}.
            Your order is being confirmed.
          </>
        )}
      </p>
      <p className="text-shreem-gray max-w-xl mb-8">
        {state?.email ? `We'll send updates to ${state.email}. ` : ''}
        {isFulfillmentConfirmed
          ? "We'll let you know as soon as it ships."
          : "We'll update you once your order is confirmed for shipment."}
      </p>
      <div className="flex flex-col sm:flex-row gap-4">
        <Link to="/collections" className="btn-primary">
          Continue Shopping
        </Link>
        {supabaseEnabled && (
          <Link to={orderNumber ? `/account/orders/${orderNumber}` : '/account/orders'} className="btn-outline">
            View my orders
          </Link>
        )}
        <button
          onClick={() => openWhatsApp(`Hi! I have a question about my order ${orderNumber ?? ''}.`)}
          className="btn-outline"
        >
          Questions? Chat with us
        </button>
      </div>
      <p className="text-xs text-shreem-gray mt-8">
        Need help? Email {site.email} or call {site.phone.display}.
      </p>
    </div>
  )
}
