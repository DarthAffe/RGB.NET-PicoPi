#include <string.h>
#include "pico/stdlib.h"
#include "pico/multicore.h"
#include "hardware/flash.h"
#include "hardware/pio.h"
#include "hardware/sync.h"
#include "hardware/watchdog.h"
#include "ws2812.pio.h"
#include "tusb.h"

#include "configuration.h"
#include "rgbnet_protocol.h"
#include "usb_descriptors.h"

// This code allows to use the Rasperry Pi PICO as PicoPiDevice.
// It talks protocol v2 (rgbnet_protocol.h) over HID and over the bulk interface, the channels are configured through it.
// The defaults of a fresh Pico are in configuration.c.

#define FIRMWARE_VERSION 0x0200

#define CHANNELS CONFIGURATION_CHANNELS
#define MAX_LEDS CONFIGURATION_MAX_LEDS

// the last sector, nothing of the firmware is there
#define CONFIG_OFFSET (PICO_FLASH_SIZE_BYTES - FLASH_SECTOR_SIZE)
#define V1_CONFIG_OFFSET (256 * 1024)

// longer than putting out all channels with all LEDs (about 0.5 s)
#define WATCHDOG_TIMEOUT_MS 1000

// the strips take the colors when the line stays low that long
#define LATCH_US 300

#define REPORT_SIZE CFG_TUD_HID_EP_BUFSIZE

// answers wait here until the host took the report before, a host that's further ahead loses them and times out
#define ANSWER_QUEUE_SIZE 32

// how long the answer of SAVE gets to reach the host before the Pico restarts
#define SAVE_ANSWER_TIME_US 50000

static const PIO CHANNEL_PIO[CHANNELS] = {pio0, pio0, pio0, pio0, pio1, pio1, pio1, pio1};
static const uint CHANNEL_SM[CHANNELS] = {0, 1, 2, 3, 0, 1, 2, 3};

static configuration _config;  // the one the Pico runs with
static configuration _pending; // set by CONFIGURE, stored by SAVE

// SET writes into _leds, the frame shown is copied to _output so the next one can arrive meanwhile
static uint8_t _leds[CHANNELS][MAX_LEDS * 3];
static uint8_t _output[CHANNELS][MAX_LEDS * 3];

static rgbnet_channel _channels[CHANNELS];
static uint8_t _id[8];

static rgbnet_board _hid_board;
static rgbnet_board _bulk_board;
static rgbnet_parser _hid_parser;
static rgbnet_parser _bulk_parser;

static uint8_t _answers[ANSWER_QUEUE_SIZE][REPORT_SIZE];
static uint8_t _answer_first = 0;
static uint8_t _answer_count = 0;

static uint8_t _bulk_input[CFG_TUD_VENDOR_EPSIZE];
static uint32_t _bulk_length = 0;
static uint32_t _bulk_position = 0;

static bool _save_requested = false;

//#### OUTPUT ####

static void init_channels(void)
{
    int offsets[2] = {-1, -1};
    for (int i = 0; i < CHANNELS; i++)
    {
        if (_config.led_counts[i] == 0) continue;

        PIO pio = CHANNEL_PIO[i];
        uint index = pio_get_index(pio);

        // the program is loaded once per PIO, all its state machines run it
        if (offsets[index] < 0)
            offsets[index] = (int)pio_add_program(pio, &ws2812_program);

        ws2812_program_init(pio, CHANNEL_SM[i], (uint)offsets[index], _config.pins[i], 800000, false);
    }
}

static void output_channel(int channel)
{
    PIO pio = CHANNEL_PIO[channel];
    uint sm = CHANNEL_SM[channel];
    const uint8_t *colors = _output[channel];
    int count = _config.led_counts[channel];

    for (int i = 0; i < count; i++)
    {
        const uint8_t *color = colors + (i * 3);
        uint32_t grb = ((uint32_t)color[1] << 24) | ((uint32_t)color[0] << 16) | ((uint32_t)color[2] << 8);
        pio_sm_put_blocking(pio, sm, grb);
    }
}

static void wait_for_latch(void)
{
    for (int i = 0; i < CHANNELS; i++)
        if (_config.led_counts[i] > 0)
            while (!pio_sm_is_tx_fifo_empty(CHANNEL_PIO[i], CHANNEL_SM[i]))
                tight_loop_contents();

    // the last color is still shifted out when the FIFO is empty
    sleep_us(LATCH_US);
}

// puts out a frame whenever core 0 hands one over and tells it when it's done
static void loop_core1(void)
{
    multicore_fifo_push_blocking(0);
    while (true)
    {
        multicore_fifo_pop_blocking();

        for (int i = 0; i < CHANNELS; i++)
            if (_config.led_counts[i] > 0)
                output_channel(i);

        wait_for_latch();
        multicore_fifo_push_blocking(0);
    }
}

//#### BOARD ####

static uint8_t show(void *context)
{
    (void)context;

    // the frame before is still put out
    multicore_fifo_pop_blocking();
    watchdog_update();

    for (int i = 0; i < CHANNELS; i++)
        memcpy(_output[i], _leds[i], (size_t)_config.led_counts[i] * 3);

    multicore_fifo_push_blocking(0);
    return RGBNET_STATUS_OK;
}

static bool is_valid_pin(void *context, uint8_t pin)
{
    (void)context;
    return configuration_is_valid_pin(pin);
}

// the protocol checked the counts and pins already
static uint8_t configure(void *context, const uint16_t *led_counts, const uint8_t *pins)
{
    (void)context;

    memcpy(_pending.led_counts, led_counts, sizeof(_pending.led_counts));
    memcpy(_pending.pins, pins, sizeof(_pending.pins));
    return RGBNET_STATUS_OK;
}

// the answer isn't sent yet, the main loop saves after it is
static void save(void *context)
{
    (void)context;
    _save_requested = true;
}

//#### HID ####

static void send_answers(void)
{
    while ((_answer_count > 0) && tud_hid_ready())
    {
        if (!tud_hid_report(0, _answers[_answer_first], REPORT_SIZE)) break;

        _answer_first = (uint8_t)((_answer_first + 1) % ANSWER_QUEUE_SIZE);
        _answer_count--;
    }
}

static void write_hid(void *context, const uint8_t *data, uint16_t length)
{
    (void)context;

    if (_answer_count == ANSWER_QUEUE_SIZE) return;

    uint8_t *report = _answers[(_answer_first + _answer_count) % ANSWER_QUEUE_SIZE];
    if (rgbnet_to_report(data, length, report, REPORT_SIZE) == 0) return;

    _answer_count++;
    send_answers();
}

uint16_t tud_hid_get_report_cb(uint8_t itf, uint8_t report_id, hid_report_type_t report_type, uint8_t *buffer, uint16_t reqlen)
{
    (void)itf;
    (void)report_id;
    (void)report_type;
    (void)buffer;
    (void)reqlen;

    return 0;
}

void tud_hid_set_report_cb(uint8_t itf, uint8_t report_id, hid_report_type_t report_type, uint8_t const *buffer, uint16_t bufsize)
{
    (void)itf;
    (void)report_id;
    (void)report_type;

    rgbnet_feed_report(&_hid_parser, buffer, bufsize);
}

void tud_hid_report_complete_cb(uint8_t instance, uint8_t const *report, uint16_t len)
{
    (void)instance;
    (void)report;
    (void)len;

    send_answers();
}

//#### BULK ####

// there's always room for the answer, the input waits while there isn't
static void write_bulk(void *context, const uint8_t *data, uint16_t length)
{
    (void)context;

    tud_vendor_write(data, length);
    tud_vendor_write_flush();
}

static void bulk_task(void)
{
    while (true)
    {
        if (_bulk_position == _bulk_length)
        {
            if (tud_vendor_available() == 0) return;

            _bulk_length = tud_vendor_read(_bulk_input, sizeof(_bulk_input));
            _bulk_position = 0;
            if (_bulk_length == 0) return;
        }

        // every byte can complete a request, its answer has to fit
        if (tud_vendor_write_available() < RGBNET_MAX_RESPONSE_SIZE) return;

        rgbnet_feed(&_bulk_parser, _bulk_input[_bulk_position++]);
    }
}

//#### USB ####

// a new host starts over with all LEDs off
void tud_umount_cb(void)
{
    rgbnet_init(&_hid_parser, &_hid_board);
    rgbnet_init(&_bulk_parser, &_bulk_board);
    _answer_count = 0;
    _bulk_length = 0;
    _bulk_position = 0;

    memset(_leds, 0, sizeof(_leds));
    show(NULL);
}

//#### CONFIGURATION ####

// nothing may run from flash meanwhile: core 1 is stopped or not started, and the interrupts are off
static void write_configuration(const configuration *config)
{
    uint8_t page[FLASH_PAGE_SIZE];
    configuration_write(config, page);

    uint32_t interrupts = save_and_disable_interrupts();
    flash_range_erase(CONFIG_OFFSET, FLASH_SECTOR_SIZE);
    flash_range_program(CONFIG_OFFSET, page, FLASH_PAGE_SIZE);
    restore_interrupts(interrupts);
}

static void load_configuration(void)
{
    const uint8_t *page = (const uint8_t *)(XIP_BASE + CONFIG_OFFSET);
    const uint8_t *v1_page = (const uint8_t *)(XIP_BASE + V1_CONFIG_OFFSET);

    // the configuration of v1 is moved once, its place isn't reserved
    if (configuration_load(&_config, page, v1_page) == CONFIGURATION_MIGRATED)
        write_configuration(&_config);

    _pending = _config;
}

// the answer goes out first, then the Pico restarts with the new configuration and the host finds it again
static void save_and_restart(void)
{
    absolute_time_t until = make_timeout_time_us(SAVE_ANSWER_TIME_US);
    while (!time_reached(until))
    {
        watchdog_update();
        tud_task();
        send_answers();
    }

    // core 1 runs from flash, it's stopped for good since the Pico restarts anyway
    multicore_reset_core1();
    write_configuration(&_pending);

    watchdog_reboot(0, 0, 0);
    while (true)
        tight_loop_contents();
}

//#### MAIN ####

static void init_boards(void)
{
    for (int i = 0; i < CHANNELS; i++)
        _channels[i] = (rgbnet_channel){_leds[i], _config.led_counts[i], _config.pins[i]};

    _hid_board = (rgbnet_board){_channels, CHANNELS, MAX_LEDS, FIRMWARE_VERSION, _id, sizeof(_id), NULL, write_hid, show, is_valid_pin, configure, save};
    _bulk_board = _hid_board;
    _bulk_board.write = write_bulk;

    // the configuration is valid, so are the boards
    rgbnet_init(&_hid_parser, &_hid_board);
    rgbnet_init(&_bulk_parser, &_bulk_board);
}

static void loop(void)
{
    watchdog_update();
    tud_task();
    send_answers();
    bulk_task();

    if (_save_requested)
        save_and_restart();
}

static void setup(void)
{
    // core 1 doesn't run yet, so the flash can be read
    uint32_t interrupts = save_and_disable_interrupts();
    flash_get_unique_id(_id);
    restore_interrupts(interrupts);
    usb_set_serial_number(_id, sizeof(_id));

    load_configuration();

    watchdog_enable(WATCHDOG_TIMEOUT_MS, 1);

    init_channels();
    init_boards();

    multicore_launch_core1(loop_core1);

    tusb_init();
}

int main(void)
{
    setup();

    while (true)
        loop();

    return 0;
}

// Configuration Validation
#if CFG_TUD_HID < 1
#error At least one HID-endpoint is required!
#endif

#if CFG_TUD_VENDOR < 1
#error The bulk-endpoint is required!
#endif

#if REPORT_SIZE != (RGBNET_HID_CHUNK_SIZE + 1)
#error The HID reports have to fit the chunks of the protocol!
#endif

#if FLASH_PAGE_SIZE != CONFIGURATION_PAGE_SIZE
#error The configuration has to be written as one flash page!
#endif
