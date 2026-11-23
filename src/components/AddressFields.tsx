import { INDIAN_STATES } from '../../shared/store'
import type { AddressInput } from '../lib/addresses'

export const inputClass =
  'w-full h-12 px-4 rounded-lg border border-shreem-black/10 bg-white text-sm focus:outline-none focus:border-shreem-gold transition-colors'

interface Props {
  value: AddressInput
  onChange: (next: AddressInput) => void
  /** Prefix for input ids so two copies can share a page. */
  idPrefix?: string
  /** Show the "Label" and "Make default" controls (address book only). */
  bookFields?: boolean
}

/** Name, mobile and Indian delivery address inputs. Used in My Addresses and at checkout. */
export default function AddressFields({ value, onChange, idPrefix = 'addr', bookFields = false }: Props) {
  const id = (k: string) => `${idPrefix}-${k}`
  const field = (key: keyof AddressInput) => ({
    id: id(key),
    value: (value[key] as string | null) ?? '',
    onChange: (e: { target: { value: string } }) => onChange({ ...value, [key]: e.target.value }),
  })

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div>
        <label htmlFor={id('full_name')} className="text-sm font-medium">Full name</label>
        <input required autoComplete="name" className={`${inputClass} mt-1`} {...field('full_name')} />
      </div>
      <div>
        <label htmlFor={id('phone')} className="text-sm font-medium">Mobile number</label>
        <input
          required
          type="tel"
          autoComplete="tel"
          inputMode="numeric"
          pattern="(\+91)?\s?[6-9][0-9]{9}"
          title="10-digit Indian mobile number"
          className={`${inputClass} mt-1`}
          {...field('phone')}
        />
      </div>
      <div className="sm:col-span-2">
        <label htmlFor={id('line1')} className="text-sm font-medium">House / flat, street</label>
        <input required autoComplete="address-line1" className={`${inputClass} mt-1`} {...field('line1')} />
      </div>
      <div className="sm:col-span-2">
        <label htmlFor={id('line2')} className="text-sm font-medium">Area, landmark (optional)</label>
        <input autoComplete="address-line2" className={`${inputClass} mt-1`} {...field('line2')} />
      </div>
      <div>
        <label htmlFor={id('city')} className="text-sm font-medium">City</label>
        <input required autoComplete="address-level2" className={`${inputClass} mt-1`} {...field('city')} />
      </div>
      <div>
        <label htmlFor={id('pincode')} className="text-sm font-medium">PIN code</label>
        <input
          required
          inputMode="numeric"
          pattern="\d{6}"
          maxLength={6}
          title="6-digit PIN code"
          autoComplete="postal-code"
          className={`${inputClass} mt-1`}
          {...field('pincode')}
        />
      </div>
      <div className={bookFields ? '' : 'sm:col-span-2'}>
        <label htmlFor={id('state')} className="text-sm font-medium">State</label>
        <select required autoComplete="address-level1" className={`${inputClass} mt-1`} {...field('state')}>
          <option value="">Choose your state</option>
          {INDIAN_STATES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>
      {bookFields && (
        <>
          <div>
            <label htmlFor={id('label')} className="text-sm font-medium">Label (optional)</label>
            <input maxLength={30} placeholder="Home, Office…" className={`${inputClass} mt-1`} {...field('label')} />
          </div>
          <label className="sm:col-span-2 inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={value.is_default}
              onChange={(e) => onChange({ ...value, is_default: e.target.checked })}
              className="w-4 h-4 accent-shreem-black"
            />
            Use as my default delivery address
          </label>
        </>
      )}
    </div>
  )
}
