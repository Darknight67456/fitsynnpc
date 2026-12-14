import { useRef, useState } from 'react'
import Button from '../../components/Button'

/** Longest side sent to the AI; FASHN works at 864 x 1296, so more only costs upload time. */
const MAX_SIDE = 1536

/** Reads an image file into a JPEG data URL no larger than MAX_SIDE (EXIF rotation applied). */
async function fileToDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const k = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * k))
  canvas.height = Math.max(1, Math.round(bitmap.height * k))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is not available in this browser.')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return canvas.toDataURL('image/jpeg', 0.9)
}

/**
 * The user's own full-body photo for the AI try-on (replaces the old mannequin).
 * Kept in memory for this visit only: it is never uploaded to FitSync storage, only sent to
 * the try-on service when the user presses Generate.
 */
export default function PersonPhotoInput({
  photo,
  onPhotoChange,
  frameClassName,
  onUseCamera,
}: {
  photo: string | null
  onPhotoChange: (photo: string | null) => void
  frameClassName: string
  /** Switches to the live camera to take the photo there instead. */
  onUseCamera: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)

  async function onFile(file: File | undefined) {
    if (!file) return
    setError('')
    if (!file.type.startsWith('image/')) {
      setError('That file is not a picture. Choose a JPG, PNG or HEIC photo.')
      return
    }
    setReading(true)
    try {
      onPhotoChange(await fileToDataUrl(file))
    } catch {
      setError('This photo could not be opened. Try another one, or take a photo with the camera.')
    } finally {
      setReading(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  return (
    <div className='space-y-3'>
      <div
        className={`relative flex w-full items-center justify-center overflow-hidden rounded-xl border border-ink/10 bg-[#edeae3] ${frameClassName}`}
        data-testid='person-photo'
      >
        {photo ? (
          <img src={photo} alt='Your photo for the try-on' className='h-full w-full object-contain' />
        ) : (
          <div className='flex max-w-xs flex-col items-center gap-3 p-6 text-center text-sm'>
            <p className='font-medium'>Add a full-body photo of yourself</p>
            <ul className='list-disc space-y-1 pl-5 text-left text-muted'>
              <li>Stand straight, facing the camera, arms a little away from your body</li>
              <li>Head to feet in the picture, with good light</li>
              <li>Fitted clothes show your shape best</li>
            </ul>
          </div>
        )}
        {reading && <p className='absolute inset-x-0 bottom-3 text-center text-sm text-muted'>Reading the photo…</p>}
      </div>

      <div className='flex flex-wrap items-center gap-2'>
        <label className='cursor-pointer rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:opacity-90 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand'>
          <input
            ref={inputRef}
            type='file'
            accept='image/*'
            className='sr-only'
            onChange={e => void onFile(e.target.files?.[0])}
            data-testid='person-photo-input'
          />
          {photo ? 'Change photo' : 'Upload photo'}
        </label>
        <Button variant='secondary' onClick={onUseCamera}>
          Use camera instead
        </Button>
        {photo && (
          <Button variant='ghost' onClick={() => onPhotoChange(null)}>
            Remove photo
          </Button>
        )}
      </div>
      {error && (
        <p className='text-sm text-red-700' role='alert'>
          {error}
        </p>
      )}
      <p className='text-xs text-muted'>
        Your photo stays in this browser tab. It is only sent to the AI try-on when you press Generate, and FitSync does not
        save it.
      </p>
    </div>
  )
}
