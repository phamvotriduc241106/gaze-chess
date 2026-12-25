import type {
  VisionDelegate,
  VisionWorkerRequest,
  VisionWorkerResponse,
} from '../workers/vision.worker';
import type { BlendshapeCategoryLike } from './BlinkDetector';
import type { NormalizedLandmarkLike } from './IrisTracker';

export const DEFAULT_VISION_TARGET_FPS = 20;

export interface VisionFramePayload {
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

export interface VisionTelemetry {
  delegate: VisionDelegate;
  ready: boolean;
  initTimeMs: number;
  lastInferenceMs: number;
  p95InferenceMs: number;
  throughputFps: number;
  processedFrames: number;
  droppedFrames: number;
  inFlight: boolean;
}

/**
 * Orchestrates MediaPipe FaceLandmarker inside `vision.worker.ts`.
 * Enforces a single inference request in flight and drops stale frames
 * instead of queuing, keeping latency bounded.
 */
export class FaceTracker {
  private worker: Worker | null = null;
  private ready = false;
  private inFlight = false;
  private nextFrameId = 1;
  private lastSubmitTimestampMs = -Infinity;
  private targetFps: number;
  private delegate: VisionDelegate;
  private initTimeMs = 0;
  private lastInferenceMs = 0;
  private processedFrames = 0;
  private droppedFrames = 0;
  private recentInferenceMs: number[] = [];
  private recentResultTimestampsMs: number[] = [];

  private initResolve: ((info: { delegate: VisionDelegate; initTimeMs: number }) => void) | null = null;
  private initReject: ((err: Error) => void) | null = null;
  private onFrameCallback: ((payload: VisionFramePayload) => void) | null = null;
  private onErrorCallback: ((message: string) => void) | null = null;

  constructor(
    delegate: VisionDelegate = 'CPU',
    targetFps = DEFAULT_VISION_TARGET_FPS,
  ) {
    this.delegate = delegate;
    this.targetFps = Math.max(1, targetFps);
  }

  public setTargetFps(fps: number): void {
    this.targetFps = Math.max(1, Math.min(30, fps));
  }

  public onFrame(cb: ((payload: VisionFramePayload) => void) | null): void {
    this.onFrameCallback = cb;
  }

  public onError(cb: ((message: string) => void) | null): void {
    this.onErrorCallback = cb;
  }

  public getTelemetry(): VisionTelemetry {
    const sorted = [...this.recentInferenceMs].sort((a, b) => a - b);
    const p95Index = sorted.length > 0 ? Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95)) : 0;
    const p95InferenceMs = sorted[p95Index] ?? 0;

    let throughputFps = 0;
    if (this.recentResultTimestampsMs.length >= 2) {
      const first = this.recentResultTimestampsMs[0]!;
      const last = this.recentResultTimestampsMs[this.recentResultTimestampsMs.length - 1]!;
      const spanSec = (last - first) / 1000;
      if (spanSec > 0.05) {
        throughputFps = (this.recentResultTimestampsMs.length - 1) / spanSec;
      }
    }

    return {
      delegate: this.delegate,
      ready: this.ready,
      initTimeMs: this.initTimeMs,
      lastInferenceMs: this.lastInferenceMs,
      p95InferenceMs,
      throughputFps,
      processedFrames: this.processedFrames,
      droppedFrames: this.droppedFrames,
      inFlight: this.inFlight,
    };
  }

  public async initialize(delegate: VisionDelegate = this.delegate): Promise<{
    delegate: VisionDelegate;
    initTimeMs: number;
  }> {
    this.dispose();
    this.delegate = delegate;

    if (typeof Worker === 'undefined') {
      throw new Error('Web Workers are not supported in this environment.');
    }

    const worker = new Worker(new URL('../workers/vision.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker = worker;

    worker.onmessage = (event: MessageEvent<VisionWorkerResponse>) => {
      const msg = event.data;

      if (msg.type === 'READY') {
        this.ready = true;
        this.delegate = msg.delegate;
        this.initTimeMs = msg.initTimeMs;
        this.initResolve?.({ delegate: msg.delegate, initTimeMs: msg.initTimeMs });
        this.initResolve = null;
        this.initReject = null;
        return;
      }

      if (msg.type === 'INIT_ERROR') {
        this.ready = false;
        const err = new Error(msg.error);
        this.initReject?.(err);
        this.initResolve = null;
        this.initReject = null;
        this.onErrorCallback?.(msg.error);
        return;
      }

      if (msg.type === 'FRAME_RESULT') {
        this.inFlight = false;
        this.processedFrames++;
        this.lastInferenceMs = msg.inferenceTimeMs;
        this.recentInferenceMs.push(msg.inferenceTimeMs);
        if (this.recentInferenceMs.length > 60) this.recentInferenceMs.shift();

        const nowMs = performance.now();
        this.recentResultTimestampsMs.push(nowMs);
        if (this.recentResultTimestampsMs.length > 30) {
          this.recentResultTimestampsMs.shift();
        }

        this.onFrameCallback?.({
          frameId: msg.frameId,
          timestampMs: msg.timestampMs,
          frameWidth: msg.frameWidth,
          frameHeight: msg.frameHeight,
          inferenceTimeMs: msg.inferenceTimeMs,
          faceDetected: msg.faceDetected,
          landmarks: msg.landmarks,
          blendshapes: msg.blendshapes,
          transformationMatrix: msg.transformationMatrix,
        });
        return;
      }

      if (msg.type === 'FRAME_ERROR') {
        this.inFlight = false;
        this.onErrorCallback?.(msg.error);
      }
    };

    worker.onerror = (err) => {
      this.inFlight = false;
      const message = err.message || 'Vision worker crashed.';
      this.initReject?.(new Error(message));
      this.initResolve = null;
      this.initReject = null;
      this.onErrorCallback?.(message);
    };

    return new Promise((resolve, reject) => {
      this.initResolve = resolve;
      this.initReject = reject;

      const initMsg: VisionWorkerRequest = {
        type: 'INIT',
        delegate,
        wasmBasePath: '/wasm',
        modelAssetPath: '/models/face_landmarker.task',
      };
      worker.postMessage(initMsg);
    });
  }

  /**
   * Attempts to submit a video frame to the vision worker.
   * Returns `false` if throttled by target FPS or if an inference request is already in flight.
   */
  public async submitVideoFrame(
    video: HTMLVideoElement,
    timestampMs: number,
    includeOverlayLandmarks = false,
  ): Promise<boolean> {
    if (!this.worker || !this.ready) return false;
    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return false;
    }

    const minIntervalMs = 1000 / this.targetFps;
    if (timestampMs - this.lastSubmitTimestampMs < minIntervalMs) {
      return false;
    }

    if (this.inFlight) {
      this.droppedFrames++;
      return false;
    }

    this.inFlight = true;
    this.lastSubmitTimestampMs = timestampMs;

    try {
      const bitmap = await createImageBitmap(video);
      if (!this.worker || !this.ready) {
        bitmap.close();
        this.inFlight = false;
        return false;
      }

      const frameId = this.nextFrameId++;
      const msg: VisionWorkerRequest = {
        type: 'PROCESS_FRAME',
        frameId,
        timestampMs,
        frameWidth: video.videoWidth,
        frameHeight: video.videoHeight,
        bitmap,
        includeOverlayLandmarks,
      };
      this.worker.postMessage(msg, [bitmap]);
      return true;
    } catch {
      this.inFlight = false;
      return false;
    }
  }

  public dispose(): void {
    this.ready = false;
    this.inFlight = false;
    this.recentInferenceMs = [];
    this.recentResultTimestampsMs = [];
    if (this.worker) {
      try {
        const msg: VisionWorkerRequest = { type: 'DISPOSE' };
        this.worker.postMessage(msg);
      } catch {
        // Ignore postMessage errors during teardown
      }
      this.worker.terminate();
      this.worker = null;
    }
  }
}
