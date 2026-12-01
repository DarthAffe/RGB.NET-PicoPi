// The test patterns of the configuration page. A pattern renders the colors of one channel as RGB bytes, like SET takes them.
// The phase is the time in seconds at normal speed, the page advances it faster or slower.

const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const BLUE = [0, 0, 255];
const WHITE = [255, 255, 255];

const COLOR_ORDER = [['red', RED], ['green', GREEN], ['blue', BLUE], ['white', WHITE]];
const COLOR_ORDER_STEP = 1.5;

const BREATHE_PERIOD = 3;
const RAINBOW_PERIOD = 5;

// LEDs per second, the LEDs behind the light fade out
const CHASE_RATE = 30;
const CHASE_TAIL = 4;

const MARKER_STEP = 10;

export const PATTERNS = {
    solid: {
        name: 'Solid color',
        isAnimated: false,
        usesColor: true,
        hint: 'Every LED shows the color. An LED that stays dark or shows another color, and all LEDs after it, point to a bad LED or connection there.'
    },
    breathe: {
        name: 'Breathe',
        isAnimated: true,
        usesColor: true,
        hint: 'Every LED fades the color in and out.'
    },
    rainbow: {
        name: 'Rainbow',
        isAnimated: true,
        usesColor: false,
        hint: 'A rainbow runs along the LEDs, so every LED shows every color.'
    },
    chase: {
        name: 'Chase',
        isAnimated: true,
        usesColor: true,
        hint: 'A light runs from the first LED to the last one. It shows that every LED works and which end of the strip is its start.'
    },
    colorOrder: {
        name: 'Color order',
        isAnimated: true,
        usesColor: false,
        hint: 'Red, green, blue and white, 1.5 seconds each at normal speed. If the LEDs show other colors than the ones named below, the strip expects another color order than the GRB of WS2812 LEDs.'
    },
    markers: {
        name: 'LED count',
        isAnimated: false,
        usesColor: false,
        hint: 'The first LED is green, every 10th LED is white and the last one is red. If the red LED isn\'t the last one of the strip, the LED count of the channel is wrong.'
    }
};

// what the LEDs show right now, if the pattern names it
export function describePattern(pattern, phase) {
    if (pattern !== 'colorOrder') return null;
    return COLOR_ORDER[colorOrderStep(phase)][0];
}

// color: [r, g, b], brightness: 0 to 1
export function renderPattern(pattern, ledCount, { color, brightness }, phase) {
    const colors = new Uint8Array(ledCount * 3);
    const put = (i, [r, g, b], level = 1) => {
        const factor = level * brightness;
        colors[i * 3] = Math.round(r * factor);
        colors[(i * 3) + 1] = Math.round(g * factor);
        colors[(i * 3) + 2] = Math.round(b * factor);
    };

    if (ledCount === 0) return colors;

    switch (pattern) {
        case 'solid':
            for (let i = 0; i < ledCount; i++)
                put(i, color);
            break;

        case 'breathe': {
            const level = 0.5 - (0.5 * Math.cos((2 * Math.PI * phase) / BREATHE_PERIOD));
            for (let i = 0; i < ledCount; i++)
                put(i, color, level);
            break;
        }

        case 'rainbow': {
            const shift = phase / RAINBOW_PERIOD;
            for (let i = 0; i < ledCount; i++)
                put(i, hue((i / ledCount) + shift));
            break;
        }

        case 'chase': {
            const head = Math.floor(phase * CHASE_RATE) % ledCount;
            for (let t = 0; (t < CHASE_TAIL) && (t <= head); t++)
                put(head - t, color, 1 - (t / CHASE_TAIL));
            break;
        }

        case 'colorOrder': {
            const step = COLOR_ORDER[colorOrderStep(phase)][1];
            for (let i = 0; i < ledCount; i++)
                put(i, step);
            break;
        }

        case 'markers':
            for (let i = MARKER_STEP - 1; i < ledCount; i += MARKER_STEP)
                put(i, WHITE);
            put(0, GREEN);
            put(ledCount - 1, RED);
            break;

        default:
            throw new Error(`There's no pattern ${pattern}.`);
    }

    return colors;
}

function colorOrderStep(phase) {
    return Math.floor(phase / COLOR_ORDER_STEP) % COLOR_ORDER.length;
}

// the fully saturated color of the hue, 0 to 1 is once around
function hue(value) {
    const h = (value - Math.floor(value)) * 6;
    const x = h - Math.floor(h);
    const rgb = [[1, x, 0], [1 - x, 1, 0], [0, 1, x], [0, 1 - x, 1], [x, 0, 1], [1, 0, 1 - x]][Math.floor(h) % 6];
    return rgb.map(c => c * 255);
}

// "#rrggbb" of a color input
export function parseColor(value) {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
    if (match === null) throw new Error(`${value} isn't a color.`);
    return match.slice(1).map(x => parseInt(x, 16));
}
