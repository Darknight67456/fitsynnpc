import { GestureRecognizer, PoseLandmarker } from '@mediapipe/tasks-vision'
// Served from this site (bundled by Vite), so the camera feature does not depend on a CDN.
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_internal.js?url'
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url'

/** Pose Landmarker "lite" model (float16, ~5.8 MB), stored in public/models/mediapipe/. */
export const POSE_MODEL_URL = '/models/mediapipe/pose_landmarker_lite.task'
/** Gesture Recognizer model with the canned gestures (incl. "Victory"), ~8.4 MB, stored next to it. */
export const GESTURE_MODEL_URL = '/models/mediapipe/gesture_recognizer.task'

export type { GestureRecognizer, PoseLandmarker }

type Delegate = 'GPU' | 'CPU'
const fileset = { wasmLoaderPath, wasmBinaryPath }

/** Tries the GPU delegate first and falls back to the CPU (no WebGL2, some phones). */
async function withDelegate<T>(name: string, create: (delegate: Delegate) => Promise<T>): Promise<{ task: T; delegate: Delegate }> {
  try {
    return { task: await create('GPU'), delegate: 'GPU' }
  } catch (gpuError) {
    console.warn(`${name}: GPU delegate unavailable, using CPU.`, gpuError)
    return { task: await create('CPU'), delegate: 'CPU' }
  }
}

/**
 * Pose Landmarker in VIDEO mode for a single person.
 * The caller owns the instance and must call close() when the camera stops.
 */
export async function createPoseLandmarker(): Promise<{ landmarker: PoseLandmarker; delegate: Delegate }> {
  const { task, delegate } = await withDelegate('Pose Landmarker', d =>
    PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: POSE_MODEL_URL, delegate: d },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputSegmentationMasks: false,
    })
  )
  return { landmarker: task, delegate }
}

/**
 * Pose Landmarker in IMAGE mode, used only by the dev-time garment preprocessing to spot
 * catalog photos where a person or a mannequin with a head is wearing the garment.
 */
export async function createImagePoseDetector(): Promise<PoseLandmarker> {
  const { task } = await withDelegate('Pose Landmarker (image)', d =>
    PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: POSE_MODEL_URL, delegate: d },
      runningMode: 'IMAGE',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
    })
  )
  return task
}

/**
 * Gesture Recognizer in VIDEO mode for one hand, run on the same <video> as the pose
 * (no second camera stream). The 0.80 threshold is applied by the trigger, so weaker
 * scores can still be shown as feedback. The caller must close() it when the camera
 * stops or hand gestures are turned off.
 */
export async function createGestureRecognizer(): Promise<{ recognizer: GestureRecognizer; delegate: Delegate }> {
  const { task, delegate } = await withDelegate('Gesture Recognizer', d =>
    GestureRecognizer.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: GESTURE_MODEL_URL, delegate: d },
      runningMode: 'VIDEO',
      numHands: 1,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    })
  )
  return { recognizer: task, delegate }
}
