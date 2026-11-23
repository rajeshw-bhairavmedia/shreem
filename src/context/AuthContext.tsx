import type { Session } from '@supabase/supabase-js'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import LoginModal from '../components/LoginModal'
import { customerDb, supabaseEnabled } from '../lib/supabase'

export interface CustomerProfile {
  full_name: string | null
  phone: string | null
}

interface AuthState {
  /** Accounts need Supabase; without it the store runs as before (WhatsApp orders). */
  enabled: boolean
  /** False until the saved session has been read. */
  ready: boolean
  user: { id: string; email: string } | null
  profile: CustomerProfile | null
  saveProfile: (p: CustomerProfile) => Promise<void>
  signOut: () => Promise<void>
  /**
   * Runs `then` straight away when signed in; otherwise asks the customer to sign
   * in with an email code first and runs `then` once they have.
   */
  requireAuth: (reason: string, then?: () => void) => void
  /** POST JSON to one of our /api functions with the customer's session token. */
  authPost: <T>(url: string, body: unknown) => Promise<T>
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(!supabaseEnabled)
  const [profile, setProfile] = useState<CustomerProfile | null>(null)
  const [prompt, setPrompt] = useState<{ reason: string } | null>(null)
  const pending = useRef<(() => void) | undefined>(undefined)

  const user = useMemo(
    () => (session?.user?.email ? { id: session.user.id, email: session.user.email.toLowerCase() } : null),
    [session],
  )

  useEffect(() => {
    if (!supabaseEnabled) return
    customerDb.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setReady(true)
    })
    const { data } = customerDb.auth.onAuthStateChange((_event, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  const loadProfile = useCallback(async () => {
    if (!user) return setProfile(null)
    const { data } = await customerDb.from('customer_profiles').select('full_name, phone').eq('user_id', user.id).maybeSingle()
    setProfile(data ?? { full_name: null, phone: null })
  }, [user])

  useEffect(() => {
    loadProfile()
  }, [loadProfile])

  const saveProfile = useCallback(
    async (p: CustomerProfile) => {
      if (!user) throw new Error('Please sign in again.')
      const row = { user_id: user.id, full_name: p.full_name?.trim() || null, phone: p.phone?.trim() || null }
      const { error } = await customerDb.from('customer_profiles').upsert(row)
      if (error) throw new Error(/phone/.test(error.message) ? 'Please enter a valid 10-digit mobile number.' : error.message)
      setProfile({ full_name: row.full_name, phone: row.phone })
    },
    [user],
  )

  const signOut = useCallback(async () => {
    await customerDb.auth.signOut()
    setProfile(null)
  }, [])

  const requireAuth = useCallback(
    (reason: string, then?: () => void) => {
      // Without Supabase there are no accounts: carry on exactly as before.
      if (user || !supabaseEnabled) return then?.()
      pending.current = then
      setPrompt({ reason })
    },
    [user],
  )

  const authPost = useCallback(async <T,>(url: string, body: unknown): Promise<T> => {
    const { data } = await customerDb.auth.getSession()
    const token = data.session?.access_token
    if (!token) throw new Error('Please sign in to continue.')
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error ?? 'Something went wrong. Please try again.')
    return json as T
  }, [])

  const onSignedIn = useCallback(() => {
    setPrompt(null)
    const then = pending.current
    pending.current = undefined
    // Let the new session reach context consumers before continuing.
    if (then) setTimeout(then, 0)
  }, [])

  const close = useCallback(() => {
    pending.current = undefined
    setPrompt(null)
  }, [])

  const value = useMemo(
    () => ({ enabled: supabaseEnabled, ready, user, profile, saveProfile, signOut, requireAuth, authPost }),
    [ready, user, profile, saveProfile, signOut, requireAuth, authPost],
  )

  return (
    <AuthContext.Provider value={value}>
      {children}
      {supabaseEnabled && <LoginModal open={!!prompt} reason={prompt?.reason ?? ''} onClose={close} onSignedIn={onSignedIn} />}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
