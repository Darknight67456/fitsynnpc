import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cameraOptions } from '../../src/modules/webcam/cameraChoice.ts'

const dev = (kind: string, deviceId: string, label: string) => ({ kind, deviceId, label }) as Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'>

const laptopAndObsbot = [
  dev('audioinput', 'mic1', 'Microphone (OBSBOT Meet SE Audio)'),
  dev('videoinput', 'cam-int', 'Integrated Camera (13d3:56ff)'),
  dev('videoinput', 'cam-obs', 'OBSBOT Meet SE StreamCamera (3564:fefe)'),
]

test('lists only cameras, without the USB id suffix', () => {
  assert.deepEqual(cameraOptions(laptopAndObsbot), [
    { deviceId: 'cam-int', label: 'Integrated Camera' },
    { deviceId: 'cam-obs', label: 'OBSBOT Meet SE StreamCamera' },
  ])
})

test('names unlabelled cameras by position', () => {
  assert.deepEqual(cameraOptions([dev('videoinput', 'a', ''), dev('videoinput', 'b', '')]), [
    { deviceId: 'a', label: 'Camera 1' },
    { deviceId: 'b', label: 'Camera 2' },
  ])
})

test('skips cameras the browser has not revealed yet (no id before permission)', () => {
  assert.deepEqual(cameraOptions([dev('videoinput', '', '')]), [])
})
