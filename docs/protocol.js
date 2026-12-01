// Protocol v2 of RGB.NET firmware, see Firmware/rgbnet_protocol.h. RGB.NET talks it in Protocol/FirmwareProtocol.cs, the tests in Tests/Web check it against the same bytes.

export const PROTOCOL_VERSION = 2;

export const SYNC = 0xa5;
export const HEADER_SIZE = 4;
export const CRC_SIZE = 1;

export const TYPE_IDENTIFY = 0x01;
export const TYPE_SET = 0x02;
export const TYPE_SHOW = 0x03;
export const TYPE_CONFIGURE = 0x04;
export const TYPE_SAVE = 0x05;
export const TYPE_VERSION = 0x0f;

export const STATUS_OK = 0x00;

const STATUS_NAMES = {
    0x01: 'bad CRC',
    0x02: 'bad length',
    0x03: 'unknown request',
    0x04: 'bad channel',
    0x05: 'out of range',
    0x06: 'bad pin',
    0x07: 'unsupported',
    0x08: 'failed'
};

export const MAGIC = 'RGB.NET';
export const MAX_CHANNELS = 8;
export const MAX_ID_LENGTH = 8;

// the longest answer is IDENTIFY with all channels and the longest id
export const MAX_RESPONSE_SIZE = HEADER_SIZE + 1 + MAGIC.length + 1 + 2 + 1 + MAX_ID_LENGTH + 2 + 1 + (3 * MAX_CHANNELS) + CRC_SIZE;

export const HID_CHUNK_SIZE = 63;
export const HID_MIN_REQUEST_CHUNK = 15;
export const HID_REPORT_SIZE = HID_CHUNK_SIZE + 1;

// the GPIOs of the RP2040, the firmware takes no others
export const MAX_PIN = 29;

//#### FRAMES ####

// the CRC of every nibble, like the firmware
const CRC_TABLE = [0x00, 0x07, 0x0e, 0x09, 0x1c, 0x1b, 0x12, 0x15, 0x38, 0x3f, 0x36, 0x31, 0x24, 0x23, 0x2a, 0x2d];

export function crc8(bytes) {
    let crc = 0;
    for (const value of bytes) {
        crc ^= value;
        crc = ((crc << 4) & 0xff) ^ CRC_TABLE[crc >> 4];
        crc = ((crc << 4) & 0xff) ^ CRC_TABLE[crc >> 4];
    }
    return crc;
}

export function createRequest(type, payload = []) {
    const frame = new Uint8Array(HEADER_SIZE + payload.length + CRC_SIZE);
    frame[0] = SYNC;
    frame[1] = payload.length & 0xff;
    frame[2] = payload.length >> 8;
    frame[3] = type;
    frame.set(payload, HEADER_SIZE);
    frame[frame.length - 1] = crc8(frame.subarray(1, frame.length - 1));
    return frame;
}

// channels: [{ ledCount, pin }], one per channel of the board
export function createConfigure(channels) {
    const payload = [channels.length];
    for (const { ledCount, pin } of channels)
        payload.push(ledCount & 0xff, ledCount >> 8, pin);

    return createRequest(TYPE_CONFIGURE, payload);
}

// colors: RGB bytes, three per LED, starting at the LED offset
export function createSet(channel, colors, offset = 0) {
    const count = Math.floor(colors.length / 3);
    const payload = new Uint8Array(5 + (count * 3));
    payload[0] = channel;
    payload[1] = offset & 0xff;
    payload[2] = offset >> 8;
    payload[3] = count & 0xff;
    payload[4] = count >> 8;
    payload.set(colors.subarray(0, count * 3), 5);

    return createRequest(TYPE_SET, payload);
}

// a report is the number of bytes, then the bytes. The host fills them up to 15, so the first byte of a VERSION request is the version command of v1.
export function toReports(frame) {
    const reports = [];
    for (let offset = 0; offset < frame.length; offset += HID_CHUNK_SIZE) {
        const chunk = frame.subarray(offset, offset + HID_CHUNK_SIZE);
        const report = new Uint8Array(HID_REPORT_SIZE);
        report[0] = Math.max(chunk.length, HID_MIN_REQUEST_CHUNK);
        report.set(chunk, 1);
        reports.push(report);
    }
    return reports;
}

export function statusName(status) {
    return STATUS_NAMES[status] ?? `status 0x${status.toString(16).padStart(2, '0')}`;
}

//#### ANSWERS ####

// finds the answers in the bytes the firmware sends, a SYNC that doesn't start a valid frame is dropped
export class FrameDecoder {
    #frame = [];
    #answers = [];

    feed(bytes) {
        for (const value of bytes)
            this.#feedByte(value);
    }

    #feedByte(value) {
        if (this.#frame.length === 0) {
            if (value === SYNC)
                this.#frame.push(value);
            return;
        }

        this.#frame.push(value);
        if (this.#frame.length < HEADER_SIZE) return;

        // every answer has at least its status
        const length = this.#frame[1] | (this.#frame[2] << 8);
        const size = HEADER_SIZE + length + CRC_SIZE;
        if ((length === 0) || (size > MAX_RESPONSE_SIZE)) {
            this.#resync();
            return;
        }

        if (this.#frame.length < size) return;

        if (crc8(this.#frame.slice(1, size - 1)) !== this.#frame[size - 1]) {
            this.#resync();
            return;
        }

        this.#answers.push({ type: this.#frame[3], status: this.#frame[4], data: Uint8Array.from(this.#frame.slice(HEADER_SIZE + 1, size - 1)) });
        this.#frame = [];
    }

    // the bytes after the SYNC might start the next frame
    #resync() {
        const pending = this.#frame.slice(1);
        this.#frame = [];
        this.feed(pending);
    }

    take() {
        return this.#answers.shift();
    }

    reset() {
        this.#frame = [];
        this.#answers = [];
    }
}

// the data of an IDENTIFY answer, after its status
export function parseIdentity(data) {
    let position = 0;
    const read = count => {
        if ((position + count) > data.length) throw new Error('The identity of the firmware is too short.');
        const bytes = data.subarray(position, position + count);
        position += count;
        return bytes;
    };
    const readByte = () => read(1)[0];
    const readUInt16 = () => {
        const bytes = read(2);
        return bytes[0] | (bytes[1] << 8);
    };

    if (String.fromCharCode(...read(MAGIC.length)) !== MAGIC) throw new Error("The device isn't running RGB.NET firmware.");

    const protocolVersion = readByte();
    const firmwareVersion = readUInt16();

    const idLength = readByte();
    if (idLength > MAX_ID_LENGTH) throw new Error(`The firmware reported an id of ${idLength} bytes.`);
    const id = Array.from(read(idLength), x => x.toString(16).toUpperCase().padStart(2, '0')).join('');

    const maxLeds = readUInt16();

    const channelCount = readByte();
    if (channelCount > MAX_CHANNELS) throw new Error(`The firmware reported ${channelCount} channels.`);

    const channels = [];
    for (let i = 0; i < channelCount; i++)
        channels.push({ ledCount: readUInt16(), pin: readByte() });

    if (position !== data.length) throw new Error('The identity of the firmware is longer than expected.');

    return { protocolVersion, firmwareVersion, id: id || null, maxLeds, channels };
}

//#### CONFIGURATION ####

// the checks of the firmware, so a configuration it would refuse isn't sent. Returns one message per broken channel, empty if it's valid.
export function validate(channels, maxLeds) {
    const errors = channels.map(() => null);
    channels.forEach(({ ledCount, pin }, i) => {
        if (!Number.isInteger(ledCount) || (ledCount < 0) || (ledCount > maxLeds))
            errors[i] = `The LED count has to be between 0 and ${maxLeds}.`;
        else if (!Number.isInteger(pin) || (pin < 0) || (pin > MAX_PIN))
            errors[i] = `The pin has to be a GPIO between 0 and ${MAX_PIN}.`;
        else {
            // two channels on one pin would drive it twice
            const other = channels.findIndex((x, j) => (j !== i) && (x.pin === pin));
            if (other >= 0)
                errors[i] = `GPIO ${pin} is used by channel ${other + 1} too.`;
        }
    });
    return errors;
}

//#### CLIENT ####

export class FirmwareError extends Error {
    constructor(type, status) {
        super(`The Pico refused the request 0x${type.toString(16).padStart(2, '0')} (${statusName(status)}).`);
        this.status = status;
    }
}

// one request at a time over the HID-interface of a Pico (a WebHID HIDDevice)
export class PicoClient {
    #device;
    #decoder = new FrameDecoder();
    #waiting = null;
    #isV1 = false;
    #onReport = event => this.#receive(new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength));

    constructor(device, timeout = 1000) {
        this.#device = device;
        this.timeout = timeout;
    }

    get device() {
        return this.#device;
    }

    async open() {
        if (!this.#device.opened)
            await this.#device.open();
        this.#device.addEventListener('inputreport', this.#onReport);
    }

    async close() {
        this.#device.removeEventListener('inputreport', this.#onReport);
        if (this.#device.opened)
            await this.#device.close();
    }

    #receive(report) {
        const count = Math.min(report[0], report.length - 1);

        // v1 answers the version request with its version and zeros, v2 never sends a single zero
        if ((count === 1) && (report[1] === 0))
            this.#isV1 = true;
        else
            this.#decoder.feed(report.subarray(1, 1 + count));

        this.#deliver();
    }

    #deliver() {
        if (this.#waiting === null) return;

        if (this.#isV1 && this.#waiting.acceptsV1) {
            this.#waiting.resolve(null);
            return;
        }

        // answers to requests of other applications are skipped
        let answer;
        while ((answer = this.#decoder.take()) !== undefined)
            if (answer.type === this.#waiting.type) {
                this.#waiting.resolve(answer);
                return;
            }
    }

    async #request(frame, acceptsV1 = false) {
        const type = frame[3];
        this.#decoder.reset();
        this.#isV1 = false;

        const waiting = { type, acceptsV1, timer: null };
        const answer = new Promise((resolve, reject) => {
            const settle = () => {
                clearTimeout(waiting.timer);
                if (this.#waiting === waiting)
                    this.#waiting = null;
            };
            waiting.resolve = value => {
                settle();
                resolve(value);
            };
            waiting.reject = error => {
                settle();
                reject(error);
            };
        });
        this.#waiting = waiting;

        try {
            for (const report of toReports(frame))
                await this.#device.sendReport(0, report);
        } catch (error) {
            if (this.#waiting === waiting)
                this.#waiting = null;
            throw error;
        }

        // a SET for many LEDs takes a while to send, the time for the answer starts when it's out. It might be there already.
        if (this.#waiting === waiting)
            waiting.timer = setTimeout(() => waiting.reject(new Error("The Pico didn't answer in time.")), this.timeout);

        return answer;
    }

    async #requestOk(frame) {
        const answer = await this.#request(frame);
        if (answer.status !== STATUS_OK) throw new FirmwareError(answer.type, answer.status);
        return answer;
    }

    // 1 for v1 firmware, it answers with its own report
    async getProtocolVersion() {
        const answer = await this.#request(createRequest(TYPE_VERSION), true);
        if (answer === null) return 1;
        if (answer.status !== STATUS_OK) throw new FirmwareError(answer.type, answer.status);
        return answer.data[0];
    }

    async identify() {
        const answer = await this.#requestOk(createRequest(TYPE_IDENTIFY));
        return parseIdentity(answer.data);
    }

    // kept until it's saved, the Pico runs with the configuration it started with
    async configure(channels) {
        await this.#requestOk(createConfigure(channels));
    }

    // stores the configuration, the Pico restarts after the answer
    async save() {
        await this.#requestOk(createRequest(TYPE_SAVE));
    }

    // the colors of the channel the Pico runs with, shown with the next SHOW
    async set(channel, colors, offset = 0) {
        await this.#requestOk(createSet(channel, colors, offset));
    }

    async show() {
        await this.#requestOk(createRequest(TYPE_SHOW));
    }
}
