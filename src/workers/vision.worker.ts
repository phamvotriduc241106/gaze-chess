import { FaceLandmarker, type WasmFileset } from '@mediapipe/tasks-vision';
import type { BlendshapeCategoryLike } from '../vision/BlinkDetector';
import type { NormalizedLandmarkLike } from '../vision/IrisTracker';

export type VisionDelegate = 'CPU' | 'GPU';

export type VisionWorkerRequest =
  | {
      type: 'INIT';
      delegate: VisionDelegate;
      wasmBasePath: string;
      modelAssetPath: string;
    }
  | {
      type: 'PROCESS_FRAME';
      frameId: number;
      timestampMs: number;
      frameWidth: number;
      frameHeight: number;
      bitmap: ImageBitmap;
      includeOverlayLandmarks: boolean;
    }
  | {
      type: 'DISPOSE';
    };

export interface VisionOverlayLandmarks {
  rightEye: { x: number; y: number }[];
  leftEye: { x: number; y: number }[];
  rightIris: { x: number; y: number }[];
  leftIris: { x: number; y: number }[];
  noseTip: { x: number; y: number } | null;
}

export type VisionWorkerResponse =
  | {
      type: 'READY';
      delegate: VisionDelegate;
      initTimeMs: number;
    }
  | {
      type: 'INIT_ERROR';
      error: string;
      delegate: VisionDelegate;
    }
  | {
      type: 'FRAME_RESULT';
      frameId: number;
      timestampMs: number;
      frameWidth: number;
      frameHeight: number;
      inferenceTimeMs: number;
      faceDetected: boolean;
      landmarks: NormalizedLandmarkLike[] | null;
      blendshapes: BlendshapeCategoryLike[] | null;
      transformationMatrix: number[] | null;
    }
  | {
      type: 'FRAME_ERROR';
      frameId: number;
      error: string;
    };

let landmarker: FaceLandmarker | null = null;
let activeDelegate: VisionDelegate = 'CPU';
let lastMonotonicVideoTs = -1;

async function buildLocalWasmFileset(wasmBasePath: string): Promise<{
  fileset: WasmFileset;
  cleanup: () => void;
}> {
  const loaderUrl = new URL(`${wasmBasePath}/vision_wasm_module_internal.js`, self.location.origin).href;
  const wasmBinaryPath = new URL(`${wasmBasePath}/vision_wasm_module_internal.wasm`, self.location.origin).href;
  const res = await fetch(loaderUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch local MediaPipe WASM loader (${res.status}).`);
  }
  const loaderSource = await res.text();
  const blobUrl = URL.createObjectURL(
    new Blob([loaderSource], { type: 'application/javascript' }),
  );
  return {
    fileset: {
      wasmLoaderPath: blobUrl,
      wasmBinaryPath,
    },
    cleanup: () => URL.revokeObjectURL(blobUrl),
  };
}

async function initLandmarker(
  delegate: VisionDelegate,
  wasmBasePath: string,
  modelAssetPath: string,
): Promise<void> {
  if (landmarker) {
    landmarker.close();
    landmarker = null;
  }

  const startMs = performance.now();
  const { fileset, cleanup } = await buildLocalWasmFileset(wasmBasePath);
  try {
    landmarker = await FaceLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath,
        delegate,
      },
      runningMode: 'VIDEO',
      numFaces: 1,
      minFaceDetectionConfidence: 0.6,
      minFacePresenceConfidence: 0.6,
      minTrackingConfidence: 0.6,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
  } finally {
    cleanup();
  }

  activeDelegate = delegate;
  lastMonotonicVideoTs = -1;

  const initTimeMs = performance.now() - startMs;
  const response: VisionWorkerResponse = {
    type: 'READY',
    delegate: activeDelegate,
    initTimeMs,
  };
  self.postMessage(response);
}

self.onmessage = async (event: MessageEvent<VisionWorkerRequest>) => {
  const msg = event.data;

  if (msg.type === 'INIT') {
    try {
      await initLandmarker(msg.delegate, msg.wasmBasePath, msg.modelAssetPath);
    } catch (err) {
      const response: VisionWorkerResponse = {
        type: 'INIT_ERROR',
        delegate: msg.delegate,
        error: err instanceof Error ? err.message : 'Failed to initialize MediaPipe FaceLandmarker.',
      };
      self.postMessage(response);
    }
    return;
  }

  if (msg.type === 'DISPOSE') {
    if (landmarker) {
      landmarker.close();
      landmarker = null;
    }
    return;
  }

  if (msg.type === 'PROCESS_FRAME') {
    const { frameId, timestampMs, frameWidth, frameHeight, bitmap } = msg;

    try {
      if (!landmarker) {
        const errResp: VisionWorkerResponse = {
          type: 'FRAME_ERROR',
          frameId,
          error: 'FaceLandmarker is not initialized.',
        };
        self.postMessage(errResp);
        return;
      }

      // MediaPipe VIDEO mode requires strictly increasing integer millisecond timestamps
      const safeTs = Math.max(Math.round(timestampMs), lastMonotonicVideoTs + 1);
      lastMonotonicVideoTs = safeTs;

      const t0 = performance.now();
      const result = landmarker.detectForVideo(bitmap, safeTs);
      const inferenceTimeMs = performance.now() - t0;

      const faceLandmarks = result.faceLandmarks?.[0] ?? null;
      const blendshapes = result.faceBlendshapes?.[0]?.categories ?? null;
      const rawMatrix = result.facialTransformationMatrixes?.[0]?.data ?? null;

      const response: VisionWorkerResponse = {
        type: 'FRAME_RESULT',
        frameId,
        timestampMs,
        frameWidth,
        frameHeight,
        inferenceTimeMs,
        faceDetected: Boolean(faceLandmarks && faceLandmarks.length > 0),
        landmarks: faceLandmarks
          ? faceLandmarks.map((l) => ({ x: l.x, y: l.y, z: l.z }))
          : null,
        blendshapes: blendshapes
          ? blendshapes.map((c) => ({ categoryName: c.categoryName, score: c.score }))
          : null,
        transformationMatrix: rawMatrix ? Array.from(rawMatrix) : null,
      };
      self.postMessage(response);
    } catch (err) {
      const response: VisionWorkerResponse = {
        type: 'FRAME_ERROR',
        frameId,
        error: err instanceof Error ? err.message : 'Frame inference failed.',
      };
      self.postMessage(response);
    } finally {
      // Always close transferred ImageBitmap immediately to prevent GPU/memory leaks
      bitmap.close();
    }
  }
};
