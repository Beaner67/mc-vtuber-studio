import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRACKING_CONFIG,
  TrackingPipeline,
  type RawFaceSample,
  type TrackingConfig,
} from '../tracking/math';

function sample(overrides: Partial<RawFaceSample> = {}): RawFaceSample {
  return {
    yaw: 0,
    pitch: 0,
    roll: 0,
    leanX: 0,
    leanY: 0,
    leanZ: 0,
    blinkLeft: 0,
    blinkRight: 0,
    jawOpen: 0,
    hasFace: true,
    ...overrides,
  };
}

describe('Phase 2: TrackingPipeline', () => {
  it('applies calibration offsets, mirror, invertNod, and bodyFollow', () => {
    const pipeline = new TrackingPipeline();
    const cfg: TrackingConfig = {
      ...DEFAULT_TRACKING_CONFIG,
      smoothing: 0,
      maxTurnSpeedDeg: 3600,
      mirror: true,
      invertNod: false,
      bodyFollow: 0.4,
    };

    pipeline.calibrate(sample({ yaw: 0.2, pitch: -0.1, roll: 0.05 }));

    const { pose: aligned } = pipeline.step(sample({ yaw: 0.2, pitch: -0.1, roll: 0.05 }), 0.016, cfg);
    expect(aligned.headYaw).toBeCloseTo(0, 3);
    expect(aligned.headPitch).toBeCloseTo(0, 3);

    // Turn +0.4 rad from calibrated neutral (mirror=true negates X/yaw to mirror screen)
    let turned = pipeline.step(sample({ yaw: 0.6, pitch: 0.1, roll: 0.05 }), 0.016, cfg).pose;
    for (let i = 0; i < 10; i++) {
      turned = pipeline.step(sample({ yaw: 0.6, pitch: 0.1, roll: 0.05 }), 0.016, cfg).pose;
    }
    expect(turned.headYaw).toBeLessThan(-0.2);
    expect(turned.bodyYaw).toBeLessThan(-0.1);

    // Non-mirrored + inverted nod flips signs relative to mirrored
    const unmirrored = pipeline.step(sample({ yaw: 0.6, pitch: 0.1 }), 0.016, {
      ...cfg,
      mirror: false,
      invertNod: true,
    }).pose;
    expect(unmirrored.headYaw).toBeGreaterThan(0);
    expect(unmirrored.headPitch).toBeLessThan(0);
  });

  it('ignores single-frame angular jumps and rate-limits turn speed', () => {
    const pipeline = new TrackingPipeline();
    const cfg: TrackingConfig = {
      ...DEFAULT_TRACKING_CONFIG,
      smoothing: 0,
      maxTurnSpeedDeg: 90,
    };

    pipeline.step(sample({ yaw: 0 }), 0.016, cfg);
    const spike = pipeline.step(sample({ yaw: 1.0 }), 0.016, cfg);
    expect(spike.status).toBe('spike_ignored');
    expect(spike.pose.headYaw).toBeCloseTo(0, 3);

    // Sustained jump is accepted on next frame, clamped by maxTurnSpeed (90 deg/s * 0.1s = ~0.157 rad)
    const sustained = pipeline.step(sample({ yaw: 0.5 }), 0.05, cfg);
    expect(sustained.status).toBe('ok');
    expect(sustained.pose.headYaw).toBeLessThanOrEqual((90 * Math.PI) / 180 * 0.05 + 0.01);
  });

  it('holds pose when face is lost and re-centres after recenterDelaySec', () => {
    const pipeline = new TrackingPipeline();
    const cfg: TrackingConfig = {
      ...DEFAULT_TRACKING_CONFIG,
      smoothing: 0,
      maxTurnSpeedDeg: 3600,
      recenterOnLost: true,
      recenterDelaySec: 1.0,
    };

    for (let i = 0; i < 15; i++) {
      pipeline.step(sample({ yaw: 0.5 }), 0.016, cfg);
    }

    // Lost for 0.4s (< 1.0s): holds pose
    const held = pipeline.step(sample({ hasFace: false }), 0.1, cfg);
    expect(held.status).toBe('held');
    const heldYaw = held.pose.headYaw;
    expect(Math.abs(heldYaw)).toBeGreaterThan(0.3);

    // Advance past 1.0s delay -> starts re-centring
    let recentered = held;
    for (let i = 0; i < 25; i++) {
      recentered = pipeline.step(sample({ hasFace: false }), 0.1, cfg);
    }
    expect(recentered.status).toBe('recentering');
    expect(Math.abs(recentered.pose.headYaw)).toBeLessThan(0.05);
  });

  it('syncs blinks by default and supports independent winks when allowWinks is true', () => {
    const pipeline = new TrackingPipeline();
    const cfg: TrackingConfig = { ...DEFAULT_TRACKING_CONFIG, mirror: false, allowWinks: false, blinkThreshold: 0.45 };

    // Only left eye closed -> below average 0.5*0.9=0.45? Give strong single-eye wink:
    const synced = pipeline.step(sample({ blinkLeft: 0.95, blinkRight: 0.0 }), 0.016, cfg).pose;
    expect(synced.blinkLeft).toBe(synced.blinkRight);

    const wink = pipeline.step(sample({ blinkLeft: 0.95, blinkRight: 0.0 }), 0.016, {
      ...cfg,
      allowWinks: true,
    }).pose;
    expect(wink.blinkLeft).toBe(true);
    expect(wink.blinkRight).toBe(false);
  });

  it('smooths high-frequency jitter when smoothing > 0', () => {
    const pipeline = new TrackingPipeline();
    const cfg: TrackingConfig = {
      ...DEFAULT_TRACKING_CONFIG,
      smoothing: 0.8,
      maxTurnSpeedDeg: 3600,
    };

    const yaws: number[] = [];
    for (let i = 0; i < 30; i++) {
      const noisy = (i % 2 === 0 ? 1 : -1) * 0.08;
      yaws.push(pipeline.step(sample({ yaw: noisy }), 0.016, cfg).pose.headYaw);
    }
    const maxResidual = Math.max(...yaws.slice(10).map(Math.abs));
    expect(maxResidual).toBeLessThan(0.04);
  });
});
