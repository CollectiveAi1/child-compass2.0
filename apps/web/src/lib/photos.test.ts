import { describe, expect, it } from 'vitest';
import { fitWithin, MAX_EDGE } from './photos';

describe('fitWithin', () => {
  it('shrinks large photos to fit the longest edge, keeping the shape', () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: MAX_EDGE, height: 1200 });
    expect(fitWithin(3024, 4032)).toEqual({ width: 1200, height: MAX_EDGE });
  });
  it('leaves small photos as they are', () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });
});
