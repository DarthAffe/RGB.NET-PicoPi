import { describePattern, parseColor, PATTERNS, renderPattern } from './patterns.js';
import { MAX_PIN, PicoClient, PROTOCOL_VERSION, validate } from './protocol.js';

const FILTER = { vendorId: 0x1209, productId: 0x2812 };

// the Pico restarts after it saved, it's waited for this long
const RESTART_TIMEOUT = 10000;

// the steps of the speed slider
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

// an animation is sent this often at most, a pattern that doesn't move only when it changed. It's checked for changes this often (ms).
const MAX_FRAME_RATE = 60;
const IDLE_TIME = 50;

const $ = id => document.getElementById(id);
const ui = {
    unsupported: $('unsupported'),
    connect: $('connect'),
    status: $('status'),
    outdated: $('outdated'),
    device: $('device'),
    firmware: $('firmware'),
    id: $('id'),
    maxLeds: $('max-leds'),
    form: $('channels'),
    rows: $('channel-rows'),
    save: $('save'),
    revert: $('revert'),
    test: $('test'),
    testControls: $('test-controls'),
    testEmpty: $('test-empty'),
    pattern: $('pattern'),
    patternHint: $('pattern-hint'),
    color: $('color'),
    brightness: $('brightness'),
    brightnessValue: $('brightness-value'),
    speed: $('speed'),
    speedValue: $('speed-value'),
    testChannels: $('test-channels'),
    testStart: $('test-start'),
    testStatus: $('test-status')
};

let client = null;
let identity = null;
let restart = null;

// state: idle, running or stopping. The loop sends the frames of the client it started with, so there's only one request at a time.
const test = { state: 'idle', client: null, channels: [], loop: null, phase: 0, isDirty: true, lit: new Set() };

//#### STATE ####

function setStatus(text, isError = false) {
    ui.status.textContent = text;
    ui.status.classList.toggle('error', isError);
}

function show(state) {
    ui.outdated.hidden = state !== 'outdated';
    ui.device.hidden = state !== 'connected';
    ui.test.hidden = state !== 'connected';
}

async function disconnect() {
    const old = client;

    // the loop ends with its next request, the Pico is gone or another one is connected
    if (test.state !== 'idle') {
        test.state = 'idle';
        test.client = null;
    }

    client = null;
    identity = null;
    if (old !== null)
        await old.close().catch(() => { });
}

async function connect(device) {
    await disconnect();

    const candidate = new PicoClient(device);
    try {
        await candidate.open();

        const version = await candidate.getProtocolVersion();
        if (version < PROTOCOL_VERSION) {
            await candidate.close();
            show('outdated');
            setStatus('');
            return false;
        }

        identity = await candidate.identify();
        client = candidate;
        render();
        renderTest();
        show('connected');
        setStatus(`Connected to ${device.productName || 'the Pico'}.`);
        return true;
    } catch (error) {
        await candidate.close().catch(() => { });
        show('none');
        setStatus(error.message, true);
        return false;
    }
}

//#### CHANNELS ####

function render() {
    const { firmwareVersion, id, maxLeds, channels } = identity;
    ui.firmware.textContent = `${firmwareVersion >> 8}.${firmwareVersion & 0xff}`;
    ui.id.textContent = id ?? '-';
    ui.maxLeds.textContent = `up to ${maxLeds}`;

    ui.rows.replaceChildren(...channels.map(({ ledCount, pin }, i) => {
        const row = document.createElement('tr');

        const name = document.createElement('th');
        name.scope = 'row';
        name.textContent = `${i + 1}`;

        const leds = numberCell(`leds-${i}`, `LEDs of channel ${i + 1}`, ledCount, maxLeds);
        const gpio = numberCell(`pin-${i}`, `GPIO of channel ${i + 1}`, pin, MAX_PIN);

        const error = document.createElement('p');
        error.className = 'row-error';
        error.id = `error-${i}`;
        error.hidden = true;
        gpio.append(error);

        row.append(name, leds, gpio);
        return row;
    }));

    check();
}

function numberCell(id, label, value, max) {
    const cell = document.createElement('td');
    const input = document.createElement('input');
    input.type = 'number';
    input.id = id;
    input.min = '0';
    input.max = `${max}`;
    input.step = '1';
    input.required = true;
    input.value = `${value}`;
    input.setAttribute('aria-label', label);
    cell.append(input);
    return cell;
}

// what's typed, an empty or broken field is NaN and fails the check
function read() {
    return identity.channels.map((_, i) => ({
        ledCount: Number($(`leds-${i}`).value === '' ? NaN : $(`leds-${i}`).value),
        pin: Number($(`pin-${i}`).value === '' ? NaN : $(`pin-${i}`).value)
    }));
}

function check() {
    // the restarting Pico is gone until it's connected again
    if (identity === null) return;

    const channels = read();
    const errors = validate(channels, identity.maxLeds);

    errors.forEach((message, i) => {
        const error = $(`error-${i}`);
        error.textContent = message ?? '';
        error.hidden = message === null;

        const isCountWrong = (message !== null) && message.startsWith('The LED count');
        $(`leds-${i}`).setAttribute('aria-invalid', `${isCountWrong}`);
        $(`pin-${i}`).setAttribute('aria-invalid', `${(message !== null) && !isCountWrong}`);
        $(`pin-${i}`).setAttribute('aria-describedby', `error-${i}`);
    });

    const isChanged = channels.some((x, i) => (x.ledCount !== identity.channels[i].ledCount) || (x.pin !== identity.channels[i].pin));
    ui.save.disabled = (restart !== null) || !isChanged || errors.some(x => x !== null);
    ui.revert.disabled = (restart !== null) || !isChanged;
}

async function save() {
    const channels = read();
    if (validate(channels, identity.maxLeds).some(x => x !== null)) return;

    // the strips keep the last colors through the restart
    await stopTest();
    if (client === null) return;

    const device = client.device;
    try {
        await client.configure(channels);

        // the Pico restarts right after the answer and comes back with the new configuration
        restart = { device, timer: setTimeout(restartFailed, RESTART_TIMEOUT) };
        setEditable(false);
        check();
        updateTest();
        await client.save();
        setStatus('Saved. The Pico restarts…');
    } catch (error) {
        if (restart !== null) {
            clearTimeout(restart.timer);
            restart = null;
        }
        setEditable(true);
        check();
        updateTest();
        setStatus(error.message, true);
    }
}

function setEditable(isEditable) {
    for (const input of ui.rows.querySelectorAll('input'))
        input.disabled = !isEditable;
}

// the browser didn't give it back by itself
function restartFailed() {
    restart = null;
    show('none');
    setStatus("The Pico wasn't found again after it restarted. Connect it again to see its configuration.", true);
}

//#### TEST ####

// the channels the Pico runs with, the ones without LEDs can't be tested
function renderTest() {
    const channels = identity.channels.map((x, index) => ({ ...x, index })).filter(x => x.ledCount > 0);
    ui.testControls.hidden = channels.length === 0;
    ui.testEmpty.hidden = channels.length > 0;

    ui.testChannels.replaceChildren(...channels.map(({ index, ledCount, pin }) => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = true;
        input.value = `${index}`;

        const details = document.createElement('small');
        details.textContent = `${ledCount} LEDs, GPIO ${pin}`;

        label.append(input, `Channel ${index + 1}`, details);
        return label;
    }));

    setTestStatus('');
    updateTest();
}

function updateTest() {
    const pattern = PATTERNS[ui.pattern.value];
    ui.patternHint.textContent = pattern.hint;
    ui.color.disabled = !pattern.usesColor;
    ui.speed.disabled = !pattern.isAnimated;
    ui.brightnessValue.textContent = `${ui.brightness.value} %`;
    ui.speedValue.textContent = `${speed()}×`;

    ui.testStart.textContent = test.state === 'idle' ? 'Start' : 'Stop';
    ui.testStart.disabled = (test.state === 'stopping') || (restart !== null);
}

function setTestStatus(text, isError = false) {
    ui.testStatus.textContent = text;
    ui.testStatus.classList.toggle('error', isError);
}

function speed() {
    return SPEEDS[Number(ui.speed.value)] ?? 1;
}

function readSettings() {
    return { color: parseColor(ui.color.value), brightness: Number(ui.brightness.value) / 100 };
}

function selectedChannels() {
    return new Set(Array.from(ui.testChannels.querySelectorAll('input:checked'), x => Number(x.value)));
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// the channels that aren't selected are turned off once
async function sendFrame(pico, pattern) {
    const selected = selectedChannels();
    const settings = readSettings();

    for (const [i, { ledCount }] of test.channels.entries()) {
        if (ledCount === 0) continue;

        if (selected.has(i)) {
            await pico.set(i, renderPattern(pattern, ledCount, settings, test.phase));
            test.lit.add(i);
        } else if (test.lit.has(i)) {
            await pico.set(i, new Uint8Array(ledCount * 3));
            test.lit.delete(i);
        }
    }

    await pico.show();
}

async function runTest(pico) {
    let last = performance.now();
    let frames = 0;
    let countedSince = last;
    let rate = null;

    try {
        while ((test.state === 'running') && (test.client === pico)) {
            const started = performance.now();
            test.phase += ((started - last) / 1000) * speed();
            last = started;

            const pattern = ui.pattern.value;
            const { isAnimated } = PATTERNS[pattern];
            if (isAnimated || test.isDirty) {
                test.isDirty = false;
                await sendFrame(pico, pattern);
                frames++;
            }

            if ((started - countedSince) >= 1000) {
                rate = Math.round((frames * 1000) / (started - countedSince));
                frames = 0;
                countedSince = started;
            }

            if (test.state === 'running') {
                const shown = describePattern(pattern, test.phase);
                const parts = [shown === null ? 'Running' : `Showing ${shown}`];
                if (isAnimated && (rate !== null))
                    parts.push(`${rate} frames/s`);
                setTestStatus(parts.join(' · '));
            }

            await delay(Math.max(0, (isAnimated ? 1000 / MAX_FRAME_RATE : IDLE_TIME) - (performance.now() - started)));
        }
    } catch (error) {
        // a Pico that's gone was reported already
        if ((test.state === 'running') && (test.client === pico)) {
            test.state = 'idle';
            test.client = null;
            setTestStatus(error.message, true);
            updateTest();
        }
    }
}

function startTest() {
    if ((test.state !== 'idle') || (client === null) || (restart !== null)) return;

    test.state = 'running';
    test.client = client;
    test.channels = identity.channels;
    test.phase = 0;
    test.isDirty = true;

    // the channels might show the colors of RGB.NET, the ones that aren't tested are turned off with the first frame
    test.lit = new Set(test.channels.flatMap((x, i) => x.ledCount > 0 ? [i] : []));

    setTestStatus('Starting…');
    updateTest();
    test.loop = runTest(client);
}

// the LEDs are turned off, the strips would keep the last frame
async function stopTest() {
    if (test.state !== 'running') return;

    const pico = test.client;
    test.state = 'stopping';
    updateTest();
    await test.loop;

    // the Pico was unplugged meanwhile
    if (test.state !== 'stopping') return;

    try {
        for (const [i, { ledCount }] of test.channels.entries())
            if (ledCount > 0)
                await pico.set(i, new Uint8Array(ledCount * 3));
        await pico.show();
        setTestStatus('The LEDs are off.');
    } catch (error) {
        if (client === pico)
            setTestStatus(error.message, true);
    }

    if (test.state === 'stopping') {
        test.state = 'idle';
        test.client = null;
    }
    updateTest();
}

//#### EVENTS ####

ui.connect.addEventListener('click', async () => {
    let devices;
    try {
        devices = await navigator.hid.requestDevice({ filters: [FILTER] });
    } catch (error) {
        setStatus(error.message, true);
        return;
    }

    // the dialog was closed without choosing one
    if (devices.length > 0)
        await connect(devices[0]);
});

ui.form.addEventListener('input', check);

ui.form.addEventListener('submit', async event => {
    event.preventDefault();
    await save();
});

ui.revert.addEventListener('click', () => {
    render();
    setStatus('The changes are undone.');
});

// a new pattern starts from its beginning, the other changes are shown with the next frame
ui.pattern.addEventListener('change', () => {
    test.phase = 0;
    test.isDirty = true;
    updateTest();
});

for (const control of [ui.color, ui.brightness, ui.speed, ui.testChannels])
    control.addEventListener('input', () => {
        test.isDirty = true;
        updateTest();
    });

ui.testStart.addEventListener('click', async () => {
    if (test.state === 'idle')
        startTest();
    else
        await stopTest();
});

function start() {
    ui.pattern.replaceChildren(...Object.entries(PATTERNS).map(([key, { name }]) => new Option(name, key)));
    updateTest();

    if (!('hid' in navigator)) {
        ui.unsupported.hidden = false;
        ui.connect.disabled = true;
        return;
    }

    navigator.hid.addEventListener('disconnect', async event => {
        if ((client === null) || (event.device !== client.device)) return;

        await disconnect();
        if (restart === null) {
            show('none');
            setStatus('The Pico was unplugged.');
        }
    });

    // the browser keeps the permission, so the restarted Pico is connected again by itself
    navigator.hid.addEventListener('connect', async event => {
        const { vendorId, productId } = event.device;
        if ((restart === null) || (vendorId !== FILTER.vendorId) || (productId !== FILTER.productId)) return;

        clearTimeout(restart.timer);
        restart = null;
        if (await connect(event.device))
            setStatus('The Pico restarted and runs with the new configuration.');
    });

    // a Pico allowed before is connected right away, if there's only one
    navigator.hid.getDevices().then(async devices => {
        const picos = devices.filter(x => (x.vendorId === FILTER.vendorId) && (x.productId === FILTER.productId));
        if ((picos.length === 1) && (client === null))
            await connect(picos[0]);
    });
}

start();
