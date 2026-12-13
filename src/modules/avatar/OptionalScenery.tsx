import { Component, Suspense, type ReactNode } from 'react'

/**
 * Decoration that may load files (the fitting room, the stone pedestal, fabric textures): shows
 * `fallback` (nothing by default) while it loads, and if a file fails, so the mannequin and the
 * page keep working.
 */
export default function OptionalScenery({
  children,
  fallback = null,
}: {
  children: ReactNode
  fallback?: ReactNode
}) {
  return (
    <SkipOnError fallback={fallback}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </SkipOnError>
  )
}

class SkipOnError extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    console.warn('Optional 3D scenery could not load; showing the plain version instead.', error)
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}
