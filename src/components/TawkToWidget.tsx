import { Loader2, MessageCircleWarning } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'

const TAWK_SRC = 'https://embed.tawk.to/6b03f0cc1820433ce7beadfd/1k83m989o'
const SCRIPT_ID = 'tawk-to-script'
const DISMISS_KEY = 'shreem:tawk-notice-dismissed'
// Time allowed for the script to load AND the widget to report ready.
const INIT_TIMEOUT_MS = 10000

type TawkApi = { showWidget?: () => void; hideWidget?: () => void; onLoad?: () => void }
type TawkWindow = Window & { Tawk_API?: TawkApi; Tawk_LoadStart?: Date }
type Status = 'loading' | 'ready' | 'failed'

const isAdminPath = (path: string) => path === '/admin' || path === '/admin/' || path.startsWith('/admin/')

const readDismissed = () => {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * Loads Tawk.to once (never on /admin routes). If the script errors, or loads
 * but the widget never fires Tawk_API.onLoad within INIT_TIMEOUT_MS, shows a
 * non-blocking notice with a retry action. The failure cause is not assumed
 * to be an ad blocker, so the copy only says "may be".
 */
export default function TawkToWidget() {
  const { pathname } = useLocation()
  const admin = isAdminPath(pathname)

  const [status, setStatus] = useState<Status>('loading')
  const [retrying, setRetrying] = useState(false)
  const [dismissed, setDismissed] = useState(true) // true until sessionStorage is read (no flash/hydration diff)

  const statusRef = useRef<Status>('loading')
  const timerRef = useRef<number | undefined>(undefined)
  const retryingRef = useRef(false)

  const update = useCallback((s: Status) => {
    statusRef.current = s
    setStatus(s)
    if (s !== 'loading') {
      window.clearTimeout(timerRef.current)
      retryingRef.current = false
      setRetrying(false)
    }
  }, [])

  // Injects the script (single instance) and starts the init watchdog.
  const load = useCallback(() => {
    const w = window as TawkWindow
    if (statusRef.current === 'ready' || document.getElementById(SCRIPT_ID)) return

    update('loading')
    w.Tawk_API = w.Tawk_API || {}
    const previousOnLoad = w.Tawk_API.onLoad
    w.Tawk_API.onLoad = () => {
      previousOnLoad?.()
      update('ready')
    }
    w.Tawk_LoadStart = new Date()

    const s = document.createElement('script')
    s.id = SCRIPT_ID
    s.async = true
    s.src = TAWK_SRC
    s.charset = 'UTF-8'
    s.setAttribute('crossorigin', '*')
    s.onerror = () => {
      s.remove() // allow a clean retry
      if (statusRef.current !== 'ready') update('failed')
    }
    document.body.appendChild(s)

    window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      if (statusRef.current === 'loading') {
        // Script loaded but widget never initialised: drop the tag so retry can re-inject.
        document.getElementById(SCRIPT_ID)?.remove()
        update('failed')
      }
    }, INIT_TIMEOUT_MS)
  }, [update])

  useEffect(() => {
    setDismissed(readDismissed())
  }, [])

  useEffect(() => {
    const w = window as TawkWindow
    if (admin) {
      w.Tawk_API?.hideWidget?.()
      return
    }
    if (statusRef.current === 'ready') w.Tawk_API?.showWidget?.()
    else load()
  }, [admin, load])

  useEffect(() => () => window.clearTimeout(timerRef.current), [])

  const retry = () => {
    if (retryingRef.current) return
    retryingRef.current = true
    setRetrying(true)
    // Clear any stale failed tag, then load afresh; update() ends the retrying state.
    document.getElementById(SCRIPT_ID)?.remove()
    statusRef.current = 'loading'
    load()
  }

  const dismiss = () => {
    setDismissed(true)
    try {
      sessionStorage.setItem(DISMISS_KEY, '1')
    } catch {
      /* storage unavailable: dismissal lasts until reload */
    }
  }

  // Visible only while failed (retry keeps it visible with a spinner until it succeeds/fails).
  if (admin || dismissed || status === 'ready' || (status !== 'failed' && !retrying)) return null

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 left-4 sm:left-auto sm:w-80 z-50 bg-white rounded-2xl shadow-card p-4"
    >
      <div className="flex items-center gap-2 mb-2">
        <MessageCircleWarning className="w-4 h-4 text-shreem-black shrink-0" />
        <h2 className="text-sm font-semibold text-shreem-black">Live chat unavailable</h2>
      </div>
      <p className="text-xs text-shreem-gray mb-2">It looks like your browser may be blocking our live chat.</p>
      <p className="text-xs text-shreem-gray mb-4">
        Please disable your ad blocker or whitelist Shreem-Lifestyle to access customer support through live chat.
      </p>
      <div className="flex flex-col gap-2">
        <button
          onClick={retry}
          disabled={retrying}
          className="w-full py-2.5 bg-shreem-black text-white text-sm font-medium rounded-full hover:opacity-90 transition-opacity disabled:opacity-70 flex items-center justify-center gap-2"
        >
          {retrying && <Loader2 className="w-4 h-4 animate-spin" />}
          I've disabled my ad blocker
        </button>
        <button
          onClick={dismiss}
          className="w-full py-2 text-sm text-shreem-gray hover:bg-shreem-black/5 rounded-full transition-colors"
        >
          Dismiss
        </button>
      </div>
      <p className="text-[11px] text-shreem-gray mt-3 text-center">You can continue shopping normally.</p>
    </div>
  )
}
