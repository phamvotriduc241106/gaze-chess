import { Matrix, SingularValueDecomposition } from 'ml-matrix';

export const DEFAULT_RIDGE_LAMBDA = 0.05;

export interface SerializedRidgeModel {
  featureCount: number;
  lambda: number;
  means: number[];
  stds: number[];
  weights: number[];
  intercept: number;
}

/**
 * Numerically stable Ridge Regression minimizing:
 *   (1 / N) * sum((prediction - target)^2) + lambda * sum(weight^2)
 * without regularizing the intercept and without explicit matrix inversion.
 */
export class RidgeRegression {
  private readonly lambda: number;
  private featureCount = 0;
  private means: number[] = [];
  private stds: number[] = [];
  private weights: number[] = [];
  private intercept = 0;
  private trained = false;

  constructor(lambda = DEFAULT_RIDGE_LAMBDA) {
    if (!Number.isFinite(lambda) || lambda < 0) {
      throw new RangeError(`Ridge lambda must be finite and >= 0, received ${lambda}`);
    }
    this.lambda = lambda;
  }

  public isTrained(): boolean {
    return this.trained;
  }

  public getLambda(): number {
    return this.lambda;
  }

  public fit(features: readonly (readonly number[])[], targets: readonly number[]): void {
    const n = features.length;
    if (n === 0 || n !== targets.length) {
      throw new Error('Training features and targets must be non-empty and equal in length.');
    }

    const firstRow = features[0];
    if (!firstRow || firstRow.length === 0) {
      throw new Error('Feature vectors must have at least 1 dimension.');
    }
    const d = firstRow.length;

    for (let i = 0; i < n; i++) {
      const row = features[i];
      if (!row || row.length !== d) {
        throw new Error(`Inconsistent feature dimension at row ${i}.`);
      }
      if (!Number.isFinite(targets[i])) {
        throw new Error(`Nonfinite target at index ${i}.`);
      }
      for (let j = 0; j < d; j++) {
        if (!Number.isFinite(row[j])) {
          throw new Error(`Nonfinite feature at (${i}, ${j}).`);
        }
      }
    }

    // 1. Compute training-set means & standard deviations
    const means = new Array<number>(d).fill(0);
    for (let i = 0; i < n; i++) {
      const row = features[i]!;
      for (let j = 0; j < d; j++) {
        means[j] = means[j]! + row[j]!;
      }
    }
    for (let j = 0; j < d; j++) {
      means[j] = means[j]! / n;
    }

    const stds = new Array<number>(d).fill(0);
    for (let i = 0; i < n; i++) {
      const row = features[i]!;
      for (let j = 0; j < d; j++) {
        const diff = row[j]! - means[j]!;
        stds[j] = stds[j]! + diff * diff;
      }
    }
    for (let j = 0; j < d; j++) {
      const s = Math.sqrt(stds[j]! / n);
      stds[j] = s > 1e-8 ? s : 1;
    }

    // 2. Standardize X and compute target mean (unregularized intercept)
    let targetMean = 0;
    for (let i = 0; i < n; i++) {
      targetMean += targets[i]!;
    }
    targetMean /= n;

    // Augmented least squares:
    //   [ (1/sqrt(N)) * X_std ; sqrt(lambda) * I_d ] w = [ (1/sqrt(N)) * (y - y_mean) ; 0_d ]
    const scale = 1 / Math.sqrt(n);
    const sqrtLambda = Math.sqrt(this.lambda);

    const augData: number[][] = [];
    const augTargets: number[] = [];

    for (let i = 0; i < n; i++) {
      const row = features[i]!;
      const scaledRow = new Array<number>(d);
      for (let j = 0; j < d; j++) {
        scaledRow[j] = ((row[j]! - means[j]!) / stds[j]!) * scale;
      }
      augData.push(scaledRow);
      augTargets.push((targets[i]! - targetMean) * scale);
    }

    for (let j = 0; j < d; j++) {
      const regRow = new Array<number>(d).fill(0);
      regRow[j] = sqrtLambda;
      augData.push(regRow);
      augTargets.push(0);
    }

    const A = new Matrix(augData);
    const b = Matrix.columnVector(augTargets);

    // SVD solve handles rank-deficient/singular matrices safely without inverting.
    const svd = new SingularValueDecomposition(A, { autoTranspose: true });
    const wVec = svd.solve(b).to1DArray();

    if (wVec.length !== d || wVec.some((v) => !Number.isFinite(v))) {
      throw new Error('Ridge regression solver produced nonfinite weights.');
    }

    this.featureCount = d;
    this.means = means;
    this.stds = stds;
    this.weights = wVec;
    this.intercept = targetMean;
    this.trained = true;
  }

  public predict(featureVector: readonly number[]): number {
    if (!this.trained) {
      throw new Error('RidgeRegression model has not been trained.');
    }
    if (featureVector.length !== this.featureCount) {
      throw new Error(
        `Expected ${this.featureCount} features, received ${featureVector.length}.`,
      );
    }

    let sum = this.intercept;
    for (let j = 0; j < this.featureCount; j++) {
      const raw = featureVector[j]!;
      if (!Number.isFinite(raw)) {
        throw new Error(`Nonfinite feature at index ${j}.`);
      }
      const standardized = (raw - this.means[j]!) / this.stds[j]!;
      sum += standardized * this.weights[j]!;
    }

    if (!Number.isFinite(sum)) {
      throw new Error('RidgeRegression prediction produced nonfinite output.');
    }

    return sum;
  }

  public toJSON(): SerializedRidgeModel {
    if (!this.trained) {
      throw new Error('Cannot serialize an untrained RidgeRegression model.');
    }
    return {
      featureCount: this.featureCount,
      lambda: this.lambda,
      means: [...this.means],
      stds: [...this.stds],
      weights: [...this.weights],
      intercept: this.intercept,
    };
  }

  public static fromJSON(data: SerializedRidgeModel): RidgeRegression {
    const model = new RidgeRegression(data.lambda);
    if (
      data.means.length !== data.featureCount ||
      data.stds.length !== data.featureCount ||
      data.weights.length !== data.featureCount ||
      !Number.isFinite(data.intercept)
    ) {
      throw new Error('Invalid serialized RidgeRegression model.');
    }
    model.featureCount = data.featureCount;
    model.means = [...data.means];
    model.stds = [...data.stds];
    model.weights = [...data.weights];
    model.intercept = data.intercept;
    model.trained = true;
    return model;
  }
}
