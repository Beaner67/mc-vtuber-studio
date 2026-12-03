import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MOUTH_CONFIG,
  MouthTracker,
  resolveMouthLevel,
} from '../tracking/mouth';
import { composeFace8x8, type FaceSet } from '../faces/faceModel';

describe('Phase 3: MouthTracker source, fallback, thresholds & hold time', () => {
  it('falls back cleanly when selected source is unavailable', () => {
    expect(
      resolveMouthLevel(
        { micAvailable: false, micLevel: 0, faceAvailable: true, jawOpen: 0.6 },
        'mic',
      ),
    ).toEqual({ level: 0.6, label: 'face (fallback)' });

    expect(
      resolveMouthLevel(
        { micAvailable: true, micLevel: 0.7, faceAvailable: false, jawOpen: 0 },
        'face',
      ),
    ).toEqual({ level: 0.7, label: 'mic (fallback)' });

    expect(
      resolveMouthLevel(
        { micAvailable: true, micLevel: 0.7, faceAvailable: true, jawOpen: 0.3 },
        'both',
      ),
    ).toEqual({ level: 0.3, label: 'both' });

    expect(
      resolveMouthLevel(
        { micAvailable: true, micLevel: 0.7, faceAvailable: false, jawOpen: 0 },
        'both',
      ),
    ).toEqual({ level: 0.7, label: 'mic (fallback)' });
  });

  it('triggers normal, closed, talking, and loud states and respects hold time', () => {
    const tracker = new MouthTracker();
    const cfg = { ...DEFAULT_MOUTH_CONFIG, talkingThreshold: 0.2, loudThreshold: 0.6, mouthHoldMs: 200 };

    expect(
      tracker.step({ micAvailable: true, micLevel: 0.05, faceAvailable: false, jawOpen: 0 }, 0.016, cfg, false).displayState,
    ).toBe('normal');

    expect(
      tracker.step({ micAvailable: true, micLevel: 0.05, faceAvailable: false, jawOpen: 0 }, 0.016, cfg, true).displayState,
    ).toBe('closed');

    expect(
      tracker.step({ micAvailable: true, micLevel: 0.7, faceAvailable: false, jawOpen: 0 }, 0.016, cfg, false).displayState,
    ).toBe('loud');

    // Drops below talking, but holds 'loud' during 200ms hold window
    expect(
      tracker.step({ micAvailable: true, micLevel: 0.0, faceAvailable: false, jawOpen: 0 }, 0.05, cfg, false).displayState,
    ).toBe('loud');

    // After hold expires, drops to normal
    expect(
      tracker.step({ micAvailable: true, micLevel: 0.0, faceAvailable: false, jawOpen: 0 }, 0.2, cfg, false).displayState,
    ).toBe('normal');
  });
});

describe('Phase 3: 8x8 face compositing with individual blinking', () => {
  it('composites left and right eyes independently while preserving mouth state', () => {
    const fill = (hex: string) => Array<string>(64).fill(hex);
    const faces: FaceSet = {
      normal: fill('#aaaaaa'),
      closed: fill('#bbbbbb'),
      talking: fill('#cccccc'),
      loud: fill('#dddddd'),
    };
    faces.talking[6 * 8 + 3] = '#111111';

    // Individual left wink while talking: x>=4, y<5 comes from closed (#bbbbbb), mouth stays talking (#111111)
    const leftWink = composeFace8x8(faces, 'talking', true, false);
    expect(leftWink[3 * 8 + 5]).toBe('#bbbbbb'); // left eye closed
    expect(leftWink[3 * 8 + 1]).toBe('#cccccc'); // right eye open
    expect(leftWink[6 * 8 + 3]).toBe('#111111'); // talking mouth preserved

    // Individual right wink while normal
    const rightWink = composeFace8x8(faces, 'normal', false, true);
    expect(rightWink[3 * 8 + 1]).toBe('#bbbbbb'); // right eye closed
    expect(rightWink[3 * 8 + 5]).toBe('#aaaaaa'); // left eye open
  });
});
