import { useCallback, useEffect, useState } from 'react'
import type { CustomerAddress } from '../../shared/store'
import { useAuth } from '../context/AuthContext'
import { customerDb } from './supabase'

export type AddressInput = Omit<CustomerAddress, 'id' | 'created_at'>

export const emptyAddress: AddressInput = {
  label: '',
  full_name: '',
  phone: '',
  line1: '',
  line2: '',
  city: '',
  state: '',
  pincode: '',
  is_default: false,
}

const COLUMNS = 'id, label, full_name, phone, line1, line2, city, state, pincode, is_default, created_at'

/** Normalises and checks an address before saving. Returns an error message, or null when valid. */
export function cleanAddress(a: AddressInput): { value: AddressInput; error: string | null } {
  const value: AddressInput = {
    ...a,
    label: a.label?.trim() || null,
    full_name: a.full_name.trim(),
    phone: a.phone.replace(/[\s-]/g, '').replace(/^(\+91|91|0)(?=\d{10}$)/, ''),
    line1: a.line1.trim(),
    line2: a.line2.trim(),
    city: a.city.trim(),
    state: a.state.trim(),
    pincode: a.pincode.trim(),
  }
  const error =
    value.full_name.length < 2 ? 'Please enter the full name.'
    : !/^[6-9]\d{9}$/.test(value.phone) ? 'Please enter a valid 10-digit mobile number.'
    : !value.line1 ? 'Please enter the house / flat and street.'
    : !value.city ? 'Please enter the city.'
    : !value.state ? 'Please choose the state.'
    : !/^\d{6}$/.test(value.pincode) ? 'Please enter a valid 6-digit PIN code.'
    : null
  return { value, error }
}

/** The signed-in customer's saved delivery addresses (default first). */
export function useAddresses() {
  const { user } = useAuth()
  const [addresses, setAddresses] = useState<CustomerAddress[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    if (!user) {
      setAddresses([])
      setLoading(false)
      return
    }
    const { data, error } = await customerDb
      .from('customer_addresses')
      .select(COLUMNS)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: true })
    if (error) setError(error.message)
    else setAddresses((data as CustomerAddress[]) ?? [])
    setLoading(false)
  }, [user])

  useEffect(() => {
    setLoading(true)
    reload()
  }, [reload])

  /** Only one default per customer (database rule), so clear the old one first. */
  const clearDefault = async (exceptId?: string) => {
    let q = customerDb.from('customer_addresses').update({ is_default: false }).eq('is_default', true)
    if (exceptId) q = q.neq('id', exceptId)
    const { error } = await q
    if (error) throw new Error(error.message)
  }

  /** Adds (no id) or updates an address. Returns the saved address. */
  const save = useCallback(
    async (input: AddressInput, id?: string): Promise<CustomerAddress> => {
      const { value, error: invalid } = cleanAddress(input)
      if (invalid) throw new Error(invalid)
      // The first address is the default automatically.
      const makeDefault = value.is_default || (!id && addresses.length === 0)
      if (makeDefault) await clearDefault(id)
      const row = { ...value, is_default: makeDefault }
      const { data, error } = id
        ? await customerDb.from('customer_addresses').update(row).eq('id', id).select(COLUMNS).single()
        : await customerDb.from('customer_addresses').insert(row).select(COLUMNS).single()
      if (error) throw new Error(/20 addresses/.test(error.message) ? 'You can save up to 20 addresses.' : 'Could not save the address. Please check the details.')
      await reload()
      return data as CustomerAddress
    },
    [addresses.length, reload],
  )

  const remove = useCallback(
    async (id: string) => {
      const wasDefault = addresses.find((a) => a.id === id)?.is_default
      const { error } = await customerDb.from('customer_addresses').delete().eq('id', id)
      if (error) throw new Error('Could not delete the address.')
      // Keep a default if any addresses remain.
      const next = addresses.find((a) => a.id !== id)
      if (wasDefault && next) await customerDb.from('customer_addresses').update({ is_default: true }).eq('id', next.id)
      await reload()
    },
    [addresses, reload],
  )

  const setDefault = useCallback(
    async (id: string) => {
      await clearDefault(id)
      const { error } = await customerDb.from('customer_addresses').update({ is_default: true }).eq('id', id)
      if (error) throw new Error('Could not update the default address.')
      await reload()
    },
    [reload],
  )

  return { addresses, loading, error, reload, save, remove, setDefault }
}
