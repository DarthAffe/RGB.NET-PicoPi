import { MAX_PIN, PicoClient, PROTOCOL_VERSION, validate } from './protocol.js';

const FILTER = { vendorId: 0x1209, productId: 0x2812 };

// the Pico restarts after it saved, it's waited for this long
const RESTART_TIMEOUT = 10000;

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
    revert: $('revert')
};

let client = null;
let identity = null;
let restart = null;

//#### STATE ####

function setStatus(text, isError = false) {
    ui.status.textContent = text;
    ui.status.classList.toggle('error', isError);
}

function show(state) {
    ui.outdated.hidden = state !== 'outdated';
    ui.device.hidden = state !== 'connected';
}

async function disconnect() {
    const old = client;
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

    const device = client.device;
    try {
        await client.configure(channels);

        // the Pico restarts right after the answer and comes back with the new configuration
        restart = { device, timer: setTimeout(restartFailed, RESTART_TIMEOUT) };
        setEditable(false);
        check();
        await client.save();
        setStatus('Saved. The Pico restarts…');
    } catch (error) {
        if (restart !== null) {
            clearTimeout(restart.timer);
            restart = null;
        }
        setEditable(true);
        check();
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

function start() {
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
