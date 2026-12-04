import { describe, expect, it } from 'vitest';
import {
  createDefaultState,
  parseImportedSettings,
  serializeSettings,
} from '../storage/settingsStore';
import { PerfMonitor, parseResolution, shadowQualityToMapSize } from '../perf/performance';

describe('Phase 6: Settings Export/Import/Reset & Performance', () => {
  it('round-trips complete settings including custom lights, camera, faces, and perf', () => {
    const state = createDefaultState();
    state.model.voxelSize = 0.85;
    state.model.showLegs = false;
    state.tracking.sensitivity = 1.65;
    state.background.type = 'green';
    state.lighting.exposure = 1.4;
    state.customLights = [{ id: 'light-1', color: '#ff8800', intensity: 2.2, x: 1, y: 2, z: 3 }];
    state.camera.preset = 'head';
    state.camera.fov = 48;
    state.performance.renderScale = 0.75;
    state.performance.fpsCap = 30;
    state.skinLabel = 'Notch';

    const json = serializeSettings(state);
    const restored = parseImportedSettings(json);

    expect(restored.model.voxelSize).toBe(0.85);
    expect(restored.model.showLegs).toBe(false);
    expect(restored.tracking.sensitivity).toBe(1.65);
    expect(restored.background.type).toBe('green');
    expect(restored.lighting.exposure).toBe(1.4);
    expect(restored.customLights).toHaveLength(1);
    expect(restored.customLights[0].color).toBe('#ff8800');
    expect(restored.camera.preset).toBe('head');
    expect(restored.camera.fov).toBe(48);
    expect(restored.performance.renderScale).toBe(0.75);
    expect(restored.performance.fpsCap).toBe(30);
    expect(restored.skinLabel).toBe('Notch');
  });

  it('rejects malformed settings JSON', () => {
    expect(() => parseImportedSettings('not json')).toThrow();
    expect(() => parseImportedSettings('[]')).toThrow();
  });

  it('computes FPS/timing samples and parses resolution & shadow presets', () => {
    const mon = new PerfMonitor();
    expect(mon.record(100, 4, 1, 1, 2)).toBeNull();
    for (let t = 200; t <= 600; t += 100) {
      mon.record(t, 5, 2, 1, 2);
    }
    const sample = mon.getLatest();
    expect(sample.fps).toBeGreaterThan(0);
    expect(sample.frameMs).toBeGreaterThan(0);

    // Capture baseline FPS without hand tracking, then verify FPS cost reporting when hand tracking runs
    for (let t = 700; t <= 1200; t += 100) {
      mon.record(t, 5, 2, 1, 2, 0, false, true);
    }
    const baseSample = mon.getLatest();
    expect(baseSample.fpsCost).toBe(0);

    for (let t = 1350; t <= 2000; t += 150) {
      mon.record(t, 12, 2, 1, 2, 10, true, true);
    }
    const handSample = mon.getLatest();
    expect(handSample.handMs).toBeGreaterThan(0);
    expect(handSample.handInferMs).toBe(10);
    expect(handSample.fpsCost).toBeGreaterThan(0);

    expect(parseResolution('1280x720')).toEqual({ width: 1280, height: 720 });
    expect(shadowQualityToMapSize('off')).toBeNull();
    expect(shadowQualityToMapSize('high')).toBe(2048);
  });
});
