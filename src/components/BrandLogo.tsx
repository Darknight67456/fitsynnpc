interface BrandLogoProps {
  className?: string
}

/** FitSync logo used on the auth screens and in the app header. */
export default function BrandLogo({ className = 'h-9 w-9' }: BrandLogoProps) {
  return <img src='/fitsync-logo.jpeg' alt='FitSync' className={`object-contain ${className}`} />
}
