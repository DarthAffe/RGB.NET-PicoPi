// The tests of the test patterns of the configuration page.
// node --test Tests/Web

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { describePattern, parseColor, PATTERNS, renderPattern } from '../../docs/patterns.js';

const FULL = { color: [255, 128, 0], brightness: 1 };

// the colors of the LEDs as [r, g, b]
const leds = colors => Array.from({ length: colors.length / 3 }, (_, i) => Array.from(colors.subarray(i * 3, (i * 3) + 3)));

test('every pattern fills the channel', () => {
    for (const pattern of Object.keys(PATTERNS)) {
        assert.equal(renderPattern(pattern, 37, FULL, 1.23).length, 37 * 3, pattern);
        assert.equal(renderPattern(pattern, 0, FULL, 1.23).length, 0, pattern);
        assert.equal(renderPattern(pattern, 1, FULL, 1.23).length, 3, pattern);
    }
});

test('an unknown pattern is refused', () => {
    assert.throws(() => renderPattern('sparkle', 3, FULL, 0), /sparkle/);
});

test('solid shows the color at the brightness', () => {
    assert.deepEqual(leds(renderPattern('solid', 2, FULL, 0)), [[255, 128, 0], [255, 128, 0]]);
    assert.deepEqual(leds(renderPattern('solid', 1, { color: [255, 128, 0], brightness: 0.5 }, 0)), [[128, 64, 0]]);
    assert.deepEqual(leds(renderPattern('solid', 1, { color: [255, 128, 0], brightness: 0 }, 0)), [[0, 0, 0]]);
});

test('breathe fades in and out', () => {
    assert.deepEqual(leds(renderPattern('breathe', 1, FULL, 0)), [[0, 0, 0]]);
    assert.deepEqual(leds(renderPattern('breathe', 1, FULL, 1.5)), [[255, 128, 0]]);
    assert.deepEqual(leds(renderPattern('breathe', 1, FULL, 3)), [[0, 0, 0]]);
});

test('the rainbow runs along the LEDs', () => {
    const start = leds(renderPattern('rainbow', 6, FULL, 0));
    assert.deepEqual(start, [[255, 0, 0], [255, 255, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255], [255, 0, 255]]);

    // a sixth of the period later every LED shows the color of the next one
    const later = leds(renderPattern('rainbow', 6, FULL, 5 / 6));
    assert.deepEqual(later, [...start.slice(1), start[0]]);
});

test('the chase runs from the first LED to the last one', () => {
    const lit = phase => leds(renderPattern('chase', 10, FULL, phase)).flatMap((x, i) => x.some(c => c > 0) ? [i] : []);

    assert.deepEqual(lit(0), [0]);
    assert.deepEqual(lit(2.5 / 30), [0, 1, 2]);
    assert.deepEqual(lit(9.5 / 30), [6, 7, 8, 9]);
    assert.deepEqual(lit(10.5 / 30), [0]);

    // the light is brightest at its head
    const colors = leds(renderPattern('chase', 10, FULL, 5.5 / 30));
    assert.deepEqual(colors[5], [255, 128, 0]);
    assert.ok(colors[4][0] < 255);
});

test('the color order shows red, green, blue and white', () => {
    const steps = [0, 1.5, 3, 4.5, 6].map(phase => [describePattern('colorOrder', phase), leds(renderPattern('colorOrder', 1, FULL, phase))[0]]);
    assert.deepEqual(steps, [
        ['red', [255, 0, 0]],
        ['green', [0, 255, 0]],
        ['blue', [0, 0, 255]],
        ['white', [255, 255, 255]],
        ['red', [255, 0, 0]]
    ]);

    assert.equal(describePattern('solid', 0), null);
});

test('the markers show the first, every 10th and the last LED', () => {
    const colors = leds(renderPattern('markers', 25, FULL, 0));
    const marked = colors.flatMap((x, i) => x.some(c => c > 0) ? [[i, x]] : []);

    assert.deepEqual(marked, [[0, [0, 255, 0]], [9, [255, 255, 255]], [19, [255, 255, 255]], [24, [255, 0, 0]]]);
});

test('the colors of the color input are read', () => {
    assert.deepEqual(parseColor('#ff8000'), [255, 128, 0]);
    assert.deepEqual(parseColor('#00FFaa'), [0, 255, 170]);
    assert.throws(() => parseColor('red'));
});
