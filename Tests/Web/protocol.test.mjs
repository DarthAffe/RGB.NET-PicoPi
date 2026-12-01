// The tests of the protocol of the configuration page, against the bytes the C and C# tests of RGB.NET check (Tests/Firmware/rgbnet_vectors.h of RGB.NET).
// RGBNET_VECTORS=<path to rgbnet_vectors.h> node --test Tests/Web

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
    crc8, createConfigure, createRequest, createSet, FirmwareError, FrameDecoder, parseIdentity, PicoClient, toReports, validate,
    HID_REPORT_SIZE, STATUS_OK, TYPE_IDENTIFY, TYPE_SAVE, TYPE_SET, TYPE_SHOW, TYPE_VERSION
} from '../../docs/protocol.js';

//#### VECTORS ####

const path = process.env.RGBNET_VECTORS;
assert.ok(path, 'RGBNET_VECTORS has to point to Tests/Firmware/rgbnet_vectors.h of RGB.NET.');

const VECTORS = Object.fromEntries([...readFileSync(path, 'utf8').matchAll(/^RGBNET_VECTOR\((\w+),([^)]*)\)/gm)]
    .map(([, name, bytes]) => [name, Uint8Array.from(bytes.split(',').map(x => parseInt(x.trim(), 16)))]));

const vector = name => {
    assert.ok(VECTORS[name], `The vector ${name} is missing.`);
    return VECTORS[name];
};

// the answer the decoder finds in a vector
const answerOf = name => {
    const decoder = new FrameDecoder();
    decoder.feed(vector(name));
    return decoder.take();
};

//#### FAKE PICO ####

// a WebHID device answering every request with the specified reports, written after the request arrived
class TestDevice extends EventTarget {
    opened = false;
    sent = [];

    constructor(answer) {
        super();
        this.answer = answer;
    }

    async open() {
        this.opened = true;
    }

    async close() {
        this.opened = false;
    }

    async sendReport(reportId, data) {
        assert.equal(reportId, 0);
        this.sent.push(Uint8Array.from(data));

        for (const report of this.answer(data) ?? [])
            setTimeout(() => {
                const event = new Event('inputreport');
                event.data = new DataView(report.buffer);
                this.dispatchEvent(event);
            }, 0);
    }
}

// the reports of the firmware, one per answer
const reportsOf = (...frames) => frames.map(frame => {
    const report = new Uint8Array(HID_REPORT_SIZE);
    report[0] = frame.length;
    report.set(frame, 1);
    return report;
});

const typeOf = report => report[4];

//#### TESTS ####

test('the requests are the ones of the firmware', () => {
    assert.deepEqual(createRequest(TYPE_VERSION), vector('VERSION_REQUEST'));
    assert.deepEqual(createRequest(TYPE_IDENTIFY), vector('IDENTIFY_REQUEST'));
    assert.deepEqual(createRequest(TYPE_SHOW), vector('SHOW_REQUEST'));
    assert.deepEqual(createRequest(TYPE_SAVE), vector('SAVE_REQUEST'));
    assert.deepEqual(createConfigure([{ ledCount: 5, pin: 6 }, { ledCount: 2, pin: 9 }]), vector('CONFIGURE_REQUEST'));
});

test('the version request is the version command of v1', () => {
    const reports = toReports(vector('VERSION_REQUEST'));
    const expected = vector('VERSION_REQUEST_REPORT');

    assert.equal(reports.length, 1);
    assert.equal(reports[0].length, HID_REPORT_SIZE);
    assert.deepEqual(reports[0].subarray(0, expected.length), expected);
    assert.ok(reports[0].subarray(expected.length).every(x => x === 0));
});

test('long frames are split into reports', () => {
    const frame = Uint8Array.from({ length: 130 }, (_, i) => i);
    const reports = toReports(frame);

    assert.deepEqual(reports.map(x => x[0]), [63, 63, 15]);
    assert.deepEqual(Uint8Array.from(reports.flatMap((x, i) => [...x.subarray(1, 1 + [63, 63, 4][i])])), frame);
});

test('the identity is read', () => {
    const answer = answerOf('IDENTIFY_RESPONSE');
    assert.equal(answer.type, TYPE_IDENTIFY);
    assert.equal(answer.status, STATUS_OK);

    assert.deepEqual(parseIdentity(answer.data), {
        protocolVersion: 2,
        firmwareVersion: 0x0201,
        id: '0102030405060708',
        maxLeds: 8,
        channels: [{ ledCount: 3, pin: 6 }, { ledCount: 0, pin: 7 }]
    });
});

test('a broken identity is refused', () => {
    const data = answerOf('IDENTIFY_RESPONSE').data;

    assert.throws(() => parseIdentity(data.subarray(0, data.length - 1)), /too short/);
    assert.throws(() => parseIdentity(Uint8Array.from([...data, 0])), /longer/);
    assert.throws(() => parseIdentity(Uint8Array.from([0x72, ...data.subarray(1)])), /RGB.NET firmware/);
});

test('bytes between answers and broken answers are skipped', () => {
    const broken = Uint8Array.from(vector('VERSION_RESPONSE'));
    broken[broken.length - 1] ^= 0xff;

    const decoder = new FrameDecoder();
    decoder.feed([0x00, 0x3e, 0xa5, 0xff, 0xff]);
    decoder.feed(broken);
    decoder.feed(vector('SHOW_RESPONSE').subarray(0, 3));
    decoder.feed(vector('SHOW_RESPONSE').subarray(3));

    assert.equal(decoder.take().type, TYPE_SHOW);
    assert.equal(decoder.take(), undefined);
});

test('the configuration is checked like the firmware does', () => {
    assert.deepEqual(validate([{ ledCount: 2048, pin: 0 }, { ledCount: 0, pin: 29 }], 2048), [null, null]);

    const errors = validate([{ ledCount: 2049, pin: 0 }, { ledCount: 1, pin: 30 }, { ledCount: 1, pin: 5 }, { ledCount: 1, pin: 5 }, { ledCount: 1.5, pin: 6 }], 2048);
    assert.match(errors[0], /between 0 and 2048/);
    assert.match(errors[1], /between 0 and 29/);
    assert.match(errors[2], /channel 4/);
    assert.match(errors[3], /channel 3/);
    assert.match(errors[4], /LED count/);
});

test('the client talks to a Pico running v2', async () => {
    const device = new TestDevice(report => {
        switch (typeOf(report)) {
            case TYPE_VERSION: return reportsOf(vector('VERSION_RESPONSE'));
            case TYPE_IDENTIFY: return reportsOf(vector('IDENTIFY_RESPONSE'));
            case 0x04: return reportsOf(vector('CONFIGURE_RESPONSE'));
            case TYPE_SAVE: return reportsOf(vector('SAVE_RESPONSE'));
        }
    });
    const client = new PicoClient(device);
    await client.open();

    assert.equal(await client.getProtocolVersion(), 2);
    assert.equal((await client.identify()).id, '0102030405060708');
    await client.configure([{ ledCount: 5, pin: 6 }, { ledCount: 2, pin: 9 }]);
    await client.save();

    assert.deepEqual(device.sent[2].subarray(1, 1 + vector('CONFIGURE_REQUEST').length), vector('CONFIGURE_REQUEST'));
    await client.close();
    assert.equal(device.opened, false);
});

test('a Pico running v1 is recognized', async () => {
    // v1 takes the first byte of the report as its command and answers with its version
    const device = new TestDevice(report => {
        if (report[0] !== 0x0f) return [];

        const answer = new Uint8Array(HID_REPORT_SIZE);
        answer[0] = 1;
        return [answer];
    });
    const client = new PicoClient(device);
    await client.open();

    assert.equal(await client.getProtocolVersion(), 1);
});

test('answers to other applications are skipped', async () => {
    const device = new TestDevice(() => reportsOf(vector('SHOW_RESPONSE'), vector('VERSION_RESPONSE')));
    const client = new PicoClient(device);
    await client.open();

    assert.equal(await client.getProtocolVersion(), 2);
});

test('a refused configuration tells why', async () => {
    const device = new TestDevice(() => reportsOf(vector('CONFIGURE_RESPONSE_BAD_PIN')));
    const client = new PicoClient(device);
    await client.open();

    await assert.rejects(client.configure([{ ledCount: 5, pin: 6 }, { ledCount: 2, pin: 99 }]), error => (error instanceof FirmwareError) && /bad pin/.test(error.message));
});

test('the CRC is the CRC-8 of the firmware', () => {
    // the check value of CRC-8 with polynomial 0x07 and initial value 0
    assert.equal(crc8(new TextEncoder().encode('123456789')), 0xf4);
});

test('a SET carries the channel, the offset, the count and the colors', () => {
    const frame = createSet(1, Uint8Array.from([10, 20, 30, 40, 50, 60]), 0x0102);
    const payload = [0x01, 0x02, 0x01, 0x02, 0x00, 10, 20, 30, 40, 50, 60];

    assert.deepEqual(Array.from(frame), [0xa5, payload.length, 0x00, TYPE_SET, ...payload, crc8([payload.length, 0x00, TYPE_SET, ...payload])]);

    // a partial color is left out
    assert.equal(createSet(0, Uint8Array.from([1, 2, 3, 4])).length, 4 + 5 + 3 + 1);
});

test('the client sets colors and shows them', async () => {
    const device = new TestDevice(report => reportsOf(createRequest(typeOf(report), [STATUS_OK])));
    const client = new PicoClient(device);
    await client.open();

    await client.set(2, Uint8Array.from([1, 2, 3]));
    await client.show();

    assert.deepEqual(device.sent.map(typeOf), [TYPE_SET, TYPE_SHOW]);
    assert.deepEqual(device.sent[0].subarray(1, 1 + 4 + 5 + 3 + 1), createSet(2, Uint8Array.from([1, 2, 3])));
});

test('a SET that takes longer to send than the timeout is answered', async () => {
    const colors = new Uint8Array(200 * 3);
    const reports = toReports(createSet(0, colors)).length;
    let received = 0;

    // the Pico answers once all reports arrived, every report takes a while
    const device = new TestDevice(() => (++received === reports) ? reportsOf(createRequest(TYPE_SET, [STATUS_OK])) : []);
    const send = device.sendReport.bind(device);
    device.sendReport = async (id, data) => {
        await new Promise(resolve => setTimeout(resolve, 10));
        await send(id, data);
    };

    const client = new PicoClient(device, 50);
    await client.open();

    assert.ok(reports * 10 > 50);
    await client.set(0, colors);
});

test('a refused SET tells why', async () => {
    const device = new TestDevice(() => reportsOf(createRequest(TYPE_SET, [0x05])));
    const client = new PicoClient(device);
    await client.open();

    await assert.rejects(client.set(0, new Uint8Array(3)), /out of range/);
});

test('a Pico that doesn\'t answer times out', async () => {
    const client = new PicoClient(new TestDevice(() => []), 50);
    await client.open();

    await assert.rejects(client.identify(), /in time/);
});
