import { ESTIMATED_PRICING_FALLBACK } from '../lib/pricing'

// Business details used across the site. Replace every value marked TODO
// with your real details before going live.
export const site = {
  name: 'Shreem Lifestyle',

  // TODO: WhatsApp Business number, country code + number, digits only.
  whatsappNumber: '919876543210',

  // TODO: real phone number and email.
  phone: { display: '+91 98765 43210', href: 'tel:+919876543210' },
  email: 'hello@shreemlifestyle.com',

  // TODO: real address.
  address: {
    short: 'Pune, Maharashtra, India',
    full: '123 Fashion Street, Koregaon Park, Pune - 411001',
  },
  hours: 'Mon - Sat: 10:00 AM - 8:00 PM',
  mapEmbedUrl:
    'https://www.google.com/maps?q=Koregaon+Park,+Pune,+Maharashtra&output=embed',

  // TODO: your social profile links.
  social: {
    instagram: 'https://instagram.com',
    facebook: 'https://facebook.com',
    linkedin: 'https://linkedin.com',
  },
  instagramHandle: '@shreemlifestyle',

  // Printed on GST invoices. TODO: your registered business details.
  business: {
    legalName: 'Shreem Lifestyle',
    gstin: '', // TODO: your 15-character GSTIN
    address: '123 Fashion Street, Koregaon Park, Pune, Maharashtra - 411001',
    state: 'Maharashtra',
    stateCode: '27',
  },

  // Display-only fallback; authoritative shipping threshold comes from GET /api/config/pricing.
  freeShippingAbove: ESTIMATED_PRICING_FALLBACK.freeShippingAbove,
}
