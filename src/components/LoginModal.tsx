import { ArrowLeft, Mail, ShieldCheck, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from '../context/AuthContext'
import { customerDb } from '../lib/supabase'

const CODE_LENGTH = 6
const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)
const inputClass =
  'w-full h-12 px-4 rounded-lg border border-shreem-black/10 bg-white text-sm focus:outline-none focus:border-shreem-gold transition-colors'

type Step = 'email' | 'code' | 'details'

interface Props {
  open: boolean
  /** Why we're asking, e.g. "to check out". */
  reason: string
  onClose: () => void
  onSignedIn: () => void
}

/** Email + one-time-code sign-in. New customers get an account automatically. */
export default function LoginModal({ open, reason, onClose, onSignedIn }: Props) {
  const { saveProfile } = useAuth()
  const [step, setStep] = useState<Step>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [cooldown, setCooldown] = useState(0)
  const firstInput = useRef<HTMLInputElement>(null)

  // Fresh start each time it opens.
  useEffect(() => {
    if (!open) return
    setStep('email')
    setCode('')
    setError(null)
    setNotice(null)
  }, [open])

  useEffect(() => {
    if (!open) return
    const t = setTimeout(() => firstInput.current?.focus(), 60)
    return () => clearTimeout(t)
  }, [open, step])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKey)
    }
  }, [open, busy, onClose])

  useEffect(() => {
    if (cooldown <= 0) return
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000)
    return () => clearTimeout(t)
  }, [cooldown])

  const sendCode = async (e?: FormEvent) => {
    e?.preventDefault()
    const address = email.trim().toLowerCase()
    if (!isEmail(address)) return setError('Please enter a valid email address.')
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch('/api/send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: address }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error ?? 'Could not send the code. Please try again.')
      setEmail(address)
      setCode('')
      setStep('code')
      setCooldown(data.resendAfter ?? 60)
      setNotice(`We sent a ${CODE_LENGTH}-digit code to ${address}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the code.')
      const wait = err instanceof Error ? Number(err.message.match(/wait (\d+) seconds/)?.[1]) : 0
      if (wait) setCooldown(wait)
    } finally {
      setBusy(false)
    }
  }

  const verify = async (token = code) => {
    if (token.length !== CODE_LENGTH || busy) return
    setBusy(true)
    setError(null)
    const { data, error } = await customerDb.auth.verifyOtp({ email, token, type: 'email' })
    if (error || !data.session) {
      setBusy(false)
      setCode('')
      return setError(/expired|invalid/i.test(error?.message ?? '') ? 'That code is incorrect or has expired. Please try again or request a new code.' : error?.message ?? 'Could not verify the code.')
    }
    // New customers (no name yet) add their details once; everyone else continues.
    const { data: profile } = await customerDb
      .from('customer_profiles')
      .select('full_name, phone')
      .eq('user_id', data.session.user.id)
      .maybeSingle()
    setBusy(false)
    if (profile?.full_name) return onSignedIn()
    setName('')
    setPhone(profile?.phone ?? '')
    setStep('details')
  }

  const saveDetails = async (e: FormEvent) => {
    e.preventDefault()
    if (name.trim().length < 2) return setError('Please enter your full name.')
    const mobile = phone.replace(/[\s-]/g, '').replace(/^(\+91|91|0)(?=\d{10}$)/, '')
    if (mobile && !/^[6-9]\d{9}$/.test(mobile)) return setError('Please enter a valid 10-digit mobile number, or leave it empty.')
    setBusy(true)
    setError(null)
    try {
      await saveProfile({ full_name: name, phone: mobile || null })
      onSignedIn()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save your details.')
    } finally {
      setBusy(false)
    }
  }

  const title = step === 'details' ? 'Welcome to Shreem' : step === 'code' ? 'Enter your code' : 'Sign in or create account'

  return createPortal(
    <div
      className={`fixed inset-0 z-[70] flex sm:items-center sm:justify-center sm:p-4 transition-all duration-300 ${
        open ? 'opacity-100 pointer-events-auto visible' : 'opacity-0 pointer-events-none invisible'
      }`}
      aria-hidden={!open}
    >
      <div className="absolute inset-0 bg-shreem-black/30 backdrop-blur-sm" onClick={() => !busy && onClose()} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-title"
        className={`relative flex flex-col w-full h-full sm:h-auto sm:max-w-md bg-shreem-cream sm:rounded-2xl shadow-nav transition-transform duration-300 ${
          open ? 'translate-y-0 sm:scale-100' : 'translate-y-full sm:translate-y-0 sm:scale-95'
        }`}
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-2">
          {step === 'code' ? (
            <button type="button" onClick={() => { setStep('email'); setError(null); setNotice(null) }} className="p-2 -ml-2 hover:bg-shreem-black/5 rounded-full" aria-label="Change email">
              <ArrowLeft className="w-5 h-5" />
            </button>
          ) : (
            <span />
          )}
          {step !== 'details' && (
            <button type="button" onClick={onClose} disabled={busy} className="p-2 -mr-2 hover:bg-shreem-black/5 rounded-full" aria-label="Close sign in">
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-6 pb-8 pt-2">
          <div className="w-12 h-12 rounded-full bg-shreem-gold/15 flex items-center justify-center mb-4">
            {step === 'code' ? <ShieldCheck className="w-6 h-6 text-shreem-gold" /> : <Mail className="w-6 h-6 text-shreem-gold" />}
          </div>
          <h2 id="login-title" className="font-display font-black tracking-tight text-2xl mb-2">
            {title}
          </h2>

          {step === 'email' && (
            <form onSubmit={sendCode} noValidate>
              <p className="text-sm text-shreem-gray mb-6">
                {reason ? `Sign in ${reason}. ` : ''}Enter your email and we&apos;ll send you a {CODE_LENGTH}-digit code. New here? We&apos;ll create your account.
              </p>
              <label htmlFor="login-email" className="text-sm font-medium">Email address</label>
              <input
                ref={firstInput}
                id="login-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className={`${inputClass} mt-1`}
              />
              {error && <p className="text-sm text-red-600 mt-3" role="alert">{error}</p>}
              <button type="submit" disabled={busy || cooldown > 0} className="w-full btn-primary mt-6 disabled:opacity-60">
                {busy ? 'Sending…' : cooldown > 0 ? `Send code (${cooldown}s)` : 'Send code'}
              </button>
            </form>
          )}

          {step === 'code' && (
            <form onSubmit={(e) => { e.preventDefault(); verify() }}>
              {notice && <p className="text-sm text-shreem-gray mb-6">{notice} It expires in 10 minutes. Check your spam folder if you don&apos;t see it.</p>}
              <label htmlFor="login-code" className="text-sm font-medium">Verification code</label>
              <input
                ref={firstInput}
                id="login-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d*"
                maxLength={CODE_LENGTH}
                value={code}
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH)
                  setCode(digits)
                  if (digits.length === CODE_LENGTH) verify(digits)
                }}
                placeholder={'•'.repeat(CODE_LENGTH)}
                className={`${inputClass} mt-1 h-14 text-center text-2xl font-semibold tracking-[0.5em] placeholder:tracking-[0.5em]`}
                aria-describedby="login-code-help"
              />
              {error && <p className="text-sm text-red-600 mt-3" role="alert">{error}</p>}
              <button type="submit" disabled={busy || code.length !== CODE_LENGTH} className="w-full btn-primary mt-6 disabled:opacity-60">
                {busy ? 'Verifying…' : 'Verify & continue'}
              </button>
              <p id="login-code-help" className="text-sm text-shreem-gray text-center mt-4">
                Didn&apos;t get it?{' '}
                <button type="button" onClick={() => sendCode()} disabled={busy || cooldown > 0} className="font-medium text-shreem-black underline disabled:no-underline disabled:text-shreem-gray">
                  {cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend code'}
                </button>
              </p>
            </form>
          )}

          {step === 'details' && (
            <form onSubmit={saveDetails}>
              <p className="text-sm text-shreem-gray mb-6">Your account is ready. Add your name so we can address your orders.</p>
              <label htmlFor="login-name" className="text-sm font-medium">Full name</label>
              <input ref={firstInput} id="login-name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={`${inputClass} mt-1`} />
              <label htmlFor="login-phone" className="text-sm font-medium mt-4 block">Mobile number (optional)</label>
              <input id="login-phone" type="tel" inputMode="numeric" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className={`${inputClass} mt-1`} />
              {error && <p className="text-sm text-red-600 mt-3" role="alert">{error}</p>}
              <button type="submit" disabled={busy} className="w-full btn-primary mt-6 disabled:opacity-60">
                {busy ? 'Saving…' : 'Continue'}
              </button>
            </form>
          )}

          <p className="text-[11px] text-shreem-gray mt-6">We only use your email for your account and orders. No password needed.</p>
        </div>
      </div>
    </div>,
    document.body,
  )
}
