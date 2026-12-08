/** Which camera the Webcam tab opens, for a laptop with an external webcam plugged in. */

export interface CameraOption {
  deviceId: string
  label: string
}

/** Key for the camera the user picked last time. */
export const CAMERA_STORAGE_KEY = 'fitsync.webcam.deviceId'

/** Cameras from enumerateDevices(). Ids are empty until the site has camera permission, so those are left out. */
export function cameraOptions(devices: readonly Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'>[]): CameraOption[] {
  return devices
    .filter(d => d.kind === 'videoinput' && d.deviceId)
    .map((d, i) => ({
      deviceId: d.deviceId,
      // Chrome adds the USB vendor:product id, e.g. "OBSBOT Meet SE StreamCamera (3564:fefe)".
      label: d.label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '').trim() || `Camera ${i + 1}`,
    }))
}

/** The camera picked last time. If it was unplugged since, useLiveCamera opens the default one instead. */
export function loadSavedCamera(): string | null {
  try {
    return localStorage.getItem(CAMERA_STORAGE_KEY)
  } catch {
    return null
  }
}

export function saveCamera(deviceId: string): void {
  try {
    localStorage.setItem(CAMERA_STORAGE_KEY, deviceId)
  } catch {
    // Private mode or storage full: the choice just isn't remembered.
  }
}
