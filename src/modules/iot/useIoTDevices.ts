import { useCallback, useEffect, useState } from 'react'
import {
  createPairingCode,
  fetchLatestFrameDataUrl,
  getDeviceStatus,
  listIoTDevices,
  revokeIoTDevice,
  type DeviceStatusResponse,
  type DeviceSummary,
  type PairResponse,
} from './iotService'

/**
 * Manages the user's paired ESP32-CAM devices, heartbeat polling, pairing codes,
 * authenticated latest-frame preview, and revocation.
 */
export function useIoTDevices(pollEnabled: boolean) {
  const [devices, setDevices] = useState<DeviceSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [deviceStatus, setDeviceStatus] = useState<DeviceStatusResponse | null>(null)
  const [latestFrameUrl, setLatestFrameUrl] = useState<string | null>(null)
  const [pairing, setPairing] = useState<PairResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const applyDevices = useCallback((list: DeviceSummary[]) => {
    setDevices(list)
    setError('')
    setSelectedId(prev => {
      if (prev && list.some(d => d.id === prev && d.status !== 'revoked')) return prev
      const active = list.find(d => d.status !== 'revoked')
      return active?.id ?? list[0]?.id ?? null
    })
  }, [])

  const refreshDevices = useCallback(async () => {
    setLoading(true)
    try {
      const list = await listIoTDevices()
      applyDevices(list)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reach the FitSync IoT server.')
    } finally {
      setLoading(false)
    }
  }, [applyDevices])

  const refreshSelectedStatus = useCallback(async (devId: string) => {
    try {
      const st = await getDeviceStatus(devId)
      setDeviceStatus(st)
      if (st.has_latest_frame) {
        const frame = await fetchLatestFrameDataUrl(devId)
        if (frame) setLatestFrameUrl(frame)
      }
    } catch {
      // Keep last known device status on transient poll errors
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    listIoTDevices()
      .then(list => {
        if (!cancelled) applyDevices(list)
      })
      .catch(err => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not reach the FitSync IoT server.')
        }
      })
    return () => {
      cancelled = true
    }
  }, [applyDevices])

  useEffect(() => {
    if (!pollEnabled) return
    const timer = window.setInterval(() => {
      void refreshDevices()
      if (selectedId) void refreshSelectedStatus(selectedId)
    }, 6000)
    return () => window.clearInterval(timer)
  }, [pollEnabled, selectedId, refreshDevices, refreshSelectedStatus])

  useEffect(() => {
    if (!selectedId) return
    let cancelled = false
    getDeviceStatus(selectedId)
      .then(async st => {
        if (cancelled) return
        setDeviceStatus(st)
        if (st.has_latest_frame) {
          const frame = await fetchLatestFrameDataUrl(selectedId)
          if (!cancelled && frame) setLatestFrameUrl(frame)
        }
      })
      .catch(() => {
        // Keep previous state on transient network errors
      })
    return () => {
      cancelled = true
    }
  }, [selectedId])

  const generatePairCode = useCallback(async (deviceName: string) => {
    setError('')
    const res = await createPairingCode(deviceName)
    setPairing(res)
    return res
  }, [])

  const disconnectDevice = useCallback(
    async (deviceId: string) => {
      setError('')
      await revokeIoTDevice(deviceId)
      await refreshDevices()
    },
    [refreshDevices]
  )

  const selectedDevice = devices.find(d => d.id === selectedId) ?? null
  const anyOnline = devices.some(d => d.is_online)

  return {
    devices,
    selectedDevice,
    selectedId,
    setSelectedId,
    deviceStatus: selectedId ? deviceStatus : null,
    latestFrameUrl,
    setLatestFrameUrl,
    pairing,
    setPairing,
    loading,
    error,
    anyOnline,
    refreshDevices,
    refreshSelectedStatus,
    generatePairCode,
    disconnectDevice,
  }
}
