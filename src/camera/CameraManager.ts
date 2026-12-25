export interface CameraDeviceInfo {
  deviceId: string;
  label: string;
}

export interface CameraStreamInfo {
  stream: MediaStream;
  deviceId: string | null;
  label: string;
  width: number;
  height: number;
  frameRate: number;
  requestedWidth: number;
  requestedHeight: number;
  requestedFrameRate: number;
  resolutionMatched: boolean;
}

export type CameraErrorCode =
  | 'unsupported'
  | 'permission_denied'
  | 'device_not_found'
  | 'device_in_use'
  | 'overconstrained'
  | 'disconnected'
  | 'unknown';

export interface CameraErrorState {
  code: CameraErrorCode;
  message: string;
}

export const REQUESTED_CAMERA_CONFIG = {
  width: 1280,
  height: 720,
  frameRate: 30,
  audio: false,
} as const;

export function classifyCameraError(err: unknown): CameraErrorState {
  if (err instanceof DOMException || (typeof err === 'object' && err !== null && 'name' in err)) {
    const name = String((err as { name: string }).name);
    const msg =
      'message' in err && typeof (err as { message: unknown }).message === 'string'
        ? (err as { message: string }).message
        : '';

    switch (name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
      case 'SecurityError':
        return {
          code: 'permission_denied',
          message:
            'Camera permission was denied. Enable webcam access in Chrome site settings and try again.',
        };
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return {
          code: 'device_not_found',
          message: 'No compatible webcam was found on this machine.',
        };
      case 'NotReadableError':
      case 'TrackStartError':
        return {
          code: 'device_in_use',
          message: 'Webcam is currently busy or locked by another application.',
        };
      case 'OverconstrainedError':
        return {
          code: 'overconstrained',
          message: `Camera constraints could not be satisfied${msg ? `: ${msg}` : '.'}`,
        };
      default:
        return {
          code: 'unknown',
          message: msg || `Camera initialization failed (${name}).`,
        };
    }
  }

  return {
    code: 'unknown',
    message: err instanceof Error ? err.message : 'Unknown camera error.',
  };
}

/**
 * Manages explicit-consent webcam acquisition via `navigator.mediaDevices.getUserMedia()`,
 * device enumeration, track cleanup, and disconnection recovery callbacks.
 */
export class CameraManager {
  private activeStream: MediaStream | null = null;
  private onDisconnectCallback: ((reason: string) => void) | null = null;
  private deviceChangeHandler: (() => void) | null = null;

  public isSupported(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices !== 'undefined' &&
      typeof navigator.mediaDevices.getUserMedia === 'function'
    );
  }

  public getActiveStream(): MediaStream | null {
    return this.activeStream;
  }

  public async enumerateVideoDevices(): Promise<CameraDeviceInfo[]> {
    if (!this.isSupported() || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
      return [];
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'videoinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Camera ${idx + 1}`,
      }));
  }

  public onDisconnect(callback: ((reason: string) => void) | null): void {
    this.onDisconnectCallback = callback;
  }

  public onDeviceChange(callback: (() => void) | null): void {
    if (
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      this.deviceChangeHandler
    ) {
      navigator.mediaDevices.removeEventListener('devicechange', this.deviceChangeHandler);
      this.deviceChangeHandler = null;
    }

    if (
      callback &&
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.addEventListener === 'function'
    ) {
      this.deviceChangeHandler = callback;
      navigator.mediaDevices.addEventListener('devicechange', callback);
    }
  }

  public async start(preferredDeviceId?: string): Promise<CameraStreamInfo> {
    if (!this.isSupported()) {
      throw {
        name: 'UnsupportedError',
        message: 'navigator.mediaDevices.getUserMedia is not available in this browser context.',
      };
    }

    this.stop();

    const videoConstraints: MediaTrackConstraints = {
      width: { ideal: REQUESTED_CAMERA_CONFIG.width },
      height: { ideal: REQUESTED_CAMERA_CONFIG.height },
      frameRate: { ideal: REQUESTED_CAMERA_CONFIG.frameRate },
    };

    if (preferredDeviceId) {
      videoConstraints.deviceId = { ideal: preferredDeviceId };
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      video: videoConstraints,
      audio: false,
    });

    this.activeStream = stream;

    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) {
      this.stop();
      throw { name: 'NotFoundError', message: 'No video track returned by camera.' };
    }

    videoTrack.onended = () => {
      if (this.activeStream === stream) {
        this.activeStream = null;
        this.onDisconnectCallback?.('Webcam track ended unexpectedly (camera disconnected).');
      }
    };

    const settings = videoTrack.getSettings();
    const width = settings.width ?? REQUESTED_CAMERA_CONFIG.width;
    const height = settings.height ?? REQUESTED_CAMERA_CONFIG.height;
    const frameRate = settings.frameRate ?? REQUESTED_CAMERA_CONFIG.frameRate;

    return {
      stream,
      deviceId: settings.deviceId ?? preferredDeviceId ?? null,
      label: videoTrack.label || 'Webcam',
      width,
      height,
      frameRate,
      requestedWidth: REQUESTED_CAMERA_CONFIG.width,
      requestedHeight: REQUESTED_CAMERA_CONFIG.height,
      requestedFrameRate: REQUESTED_CAMERA_CONFIG.frameRate,
      resolutionMatched:
        width === REQUESTED_CAMERA_CONFIG.width &&
        height === REQUESTED_CAMERA_CONFIG.height,
    };
  }

  public stop(): void {
    if (this.activeStream) {
      for (const track of this.activeStream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.activeStream = null;
    }
  }
}
