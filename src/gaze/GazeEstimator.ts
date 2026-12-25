import { isValidFeatureVector, type GazeFeatureVector } from '../vision/FeatureExtractor';
import {
  DEFAULT_RIDGE_LAMBDA,
  RidgeRegression,
  type SerializedRidgeModel,
} from './RidgeRegression';

export interface GazeTrainingSample {
  features: GazeFeatureVector;
  targetNormX: number;
  targetNormY: number;
}

export interface WorkspaceRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface GazePrediction {
  normX: number;
  normY: number;
  pixelX: number;
  pixelY: number;
}

export interface SerializedGazeEstimator {
  version: 1;
  lambda: number;
  modelX: SerializedRidgeModel;
  modelY: SerializedRidgeModel;
}

/**
 * Dual-model Ridge Regression gaze estimator predicting normalized workspace
 * (X, Y) coordinates from the 10-D eye/head feature vector.
 * Out-of-board predictions are preserved faithfully without clamping.
 */
export class GazeEstimator {
  private modelX: RidgeRegression;
  private modelY: RidgeRegression;
  private readonly lambda: number;

  constructor(lambda = DEFAULT_RIDGE_LAMBDA) {
    this.lambda = lambda;
    this.modelX = new RidgeRegression(lambda);
    this.modelY = new RidgeRegression(lambda);
  }

  public isCalibrated(): boolean {
    return this.modelX.isTrained() && this.modelY.isTrained();
  }

  public reset(): void {
    this.modelX = new RidgeRegression(this.lambda);
    this.modelY = new RidgeRegression(this.lambda);
  }

  public train(samples: readonly GazeTrainingSample[]): void {
    if (samples.length < 4) {
      throw new Error('At least 4 valid calibration observations are required to train.');
    }

    const features: GazeFeatureVector[] = [];
    const targetsX: number[] = [];
    const targetsY: number[] = [];

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]!;
      if (!isValidFeatureVector(s.features)) {
        throw new Error(`Invalid feature vector in calibration sample ${i}.`);
      }
      if (!Number.isFinite(s.targetNormX) || !Number.isFinite(s.targetNormY)) {
        throw new Error(`Nonfinite target coordinates in calibration sample ${i}.`);
      }
      features.push(s.features);
      targetsX.push(s.targetNormX);
      targetsY.push(s.targetNormY);
    }

    this.modelX = new RidgeRegression(this.lambda);
    this.modelY = new RidgeRegression(this.lambda);
    this.modelX.fit(features, targetsX);
    this.modelY.fit(features, targetsY);
  }

  public predictNormalized(
    features: readonly number[],
  ): { normX: number; normY: number } | null {
    if (!this.isCalibrated() || !isValidFeatureVector(features)) {
      return null;
    }

    try {
      const normX = this.modelX.predict(features);
      const normY = this.modelY.predict(features);
      if (!Number.isFinite(normX) || !Number.isFinite(normY)) {
        return null;
      }
      // Reject extreme numerical explosions while preserving valid out-of-board gaze
      if (Math.abs(normX) > 4 || Math.abs(normY) > 4) {
        return null;
      }
      return { normX, normY };
    } catch {
      return null;
    }
  }

  public predictWorkspace(
    features: readonly number[],
    workspaceRect: WorkspaceRect,
  ): GazePrediction | null {
    if (
      !Number.isFinite(workspaceRect.left) ||
      !Number.isFinite(workspaceRect.top) ||
      !Number.isFinite(workspaceRect.width) ||
      !Number.isFinite(workspaceRect.height) ||
      workspaceRect.width <= 0 ||
      workspaceRect.height <= 0
    ) {
      return null;
    }

    const norm = this.predictNormalized(features);
    if (!norm) return null;

    // Do NOT clamp out-of-board predictions into a valid square
    const pixelX = workspaceRect.left + norm.normX * workspaceRect.width;
    const pixelY = workspaceRect.top + norm.normY * workspaceRect.height;

    if (!Number.isFinite(pixelX) || !Number.isFinite(pixelY)) {
      return null;
    }

    return {
      normX: norm.normX,
      normY: norm.normY,
      pixelX,
      pixelY,
    };
  }

  public toJSON(): SerializedGazeEstimator {
    return {
      version: 1,
      lambda: this.lambda,
      modelX: this.modelX.toJSON(),
      modelY: this.modelY.toJSON(),
    };
  }

  public static fromJSON(data: SerializedGazeEstimator): GazeEstimator {
    const estimator = new GazeEstimator(data.lambda);
    estimator.modelX = RidgeRegression.fromJSON(data.modelX);
    estimator.modelY = RidgeRegression.fromJSON(data.modelY);
    return estimator;
  }
}
