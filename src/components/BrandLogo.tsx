/**
 * Shreem Lifestyle brand lockup: the official peacock mark + the full name.
 *
 * The official logo file (public/logo/resized-image-Promo-removebg-preview.png,
 * 160×150, transparent) has the words "Shreem Lifestyle" under the peacock; at
 * navbar size they'd be unreadably small, so only the peacock is shown (cropped
 * with CSS: it sits at x 40–118, y 8–96 of the image) and the name is set as text.
 */
const LOGO_SRC = '/logo/resized-image-Promo-removebg-preview.png'

export default function BrandLogo({ tone = 'dark', size = 'md' }: { tone?: 'dark' | 'light'; size?: 'md' | 'lg' }) {
  // Navbar size steps down a little at 1024–1279px, where the desktop menu is tight.
  // Phones get a compact version so the header icons still fit on a 360–390px screen.
  const mark = size === 'lg' ? 'h-14' : 'h-8 sm:h-12 lg:h-10 xl:h-12'
  const name = size === 'lg' ? 'text-3xl' : 'text-sm sm:text-2xl lg:text-lg xl:text-2xl'
  const sub =
    size === 'lg'
      ? 'text-[11px] tracking-[0.42em]'
      : 'text-[7px] sm:text-[10px] lg:text-[8px] xl:text-[10px] tracking-[0.3em] sm:tracking-[0.42em] lg:tracking-[0.36em] xl:tracking-[0.42em]'
  const color = tone === 'light' ? 'text-white' : 'text-shreem-black'

  return (
    <span className={`flex items-center ${size === 'lg' ? 'gap-2.5' : 'gap-1 sm:gap-2.5'}`}>
      <span className={`relative block shrink-0 overflow-hidden aspect-[78/88] ${mark}`} aria-hidden="true">
        <img
          src={LOGO_SRC}
          alt=""
          className="absolute max-w-none h-auto"
          style={{ width: '205.128%', left: '-51.282%', top: '-9.091%' }}
          width={160}
          height={150}
          decoding="async"
        />
      </span>
      <span className={`flex flex-col leading-none ${color}`}>
        <span className={`font-display font-black tracking-tight ${name}`}>SHREEM</span>
        <span className={`font-body font-medium uppercase mt-1 ${sub}`}>Lifestyle</span>
      </span>
    </span>
  )
}
