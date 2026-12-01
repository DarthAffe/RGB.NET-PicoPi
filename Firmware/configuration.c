#include "configuration.h"

#include <string.h>

#include "rgbnet_protocol.h"

//#### DEFAULTS ####

// A fresh Pico has one channel. Setting a channel to 0 LEDs disables it.
#define DEFAULT_LED_COUNT_CHANNEL_1 255
#define DEFAULT_LED_COUNT_CHANNEL_2 0
#define DEFAULT_LED_COUNT_CHANNEL_3 0
#define DEFAULT_LED_COUNT_CHANNEL_4 0
#define DEFAULT_LED_COUNT_CHANNEL_5 0
#define DEFAULT_LED_COUNT_CHANNEL_6 0
#define DEFAULT_LED_COUNT_CHANNEL_7 0
#define DEFAULT_LED_COUNT_CHANNEL_8 0

#define PIN_CHANNEL_1 8
#define PIN_CHANNEL_2 9
#define PIN_CHANNEL_3 10
#define PIN_CHANNEL_4 11
#define PIN_CHANNEL_5 12
#define PIN_CHANNEL_6 13
#define PIN_CHANNEL_7 14
#define PIN_CHANNEL_8 15

//##################

#define MAGIC_LENGTH 7

#define LAYOUT_VERSION 2
#define LAYOUT_SIZE (MAGIC_LENGTH + 1 + 1 + (3 * CONFIGURATION_CHANNELS))

#define V1_LAYOUT_VERSION 1

static const configuration DEFAULT_CONFIGURATION = {
    {DEFAULT_LED_COUNT_CHANNEL_1, DEFAULT_LED_COUNT_CHANNEL_2, DEFAULT_LED_COUNT_CHANNEL_3, DEFAULT_LED_COUNT_CHANNEL_4, DEFAULT_LED_COUNT_CHANNEL_5, DEFAULT_LED_COUNT_CHANNEL_6, DEFAULT_LED_COUNT_CHANNEL_7, DEFAULT_LED_COUNT_CHANNEL_8},
    {PIN_CHANNEL_1, PIN_CHANNEL_2, PIN_CHANNEL_3, PIN_CHANNEL_4, PIN_CHANNEL_5, PIN_CHANNEL_6, PIN_CHANNEL_7, PIN_CHANNEL_8}};

static uint8_t crc(const uint8_t *data, uint16_t length)
{
    uint8_t value = 0;
    for (uint16_t i = 0; i < length; i++)
        value = rgbnet_crc8(value, data[i]);
    return value;
}

void configuration_default(configuration *config)
{
    *config = DEFAULT_CONFIGURATION;
}

bool configuration_is_valid_pin(uint8_t pin)
{
    return pin <= CONFIGURATION_MAX_PIN;
}

bool configuration_is_valid(const configuration *config)
{
    for (int i = 0; i < CONFIGURATION_CHANNELS; i++)
    {
        if (config->led_counts[i] > CONFIGURATION_MAX_LEDS) return false;
        if (!configuration_is_valid_pin(config->pins[i])) return false;

        // two channels on one pin would drive it twice
        for (int j = 0; j < i; j++)
            if (config->pins[j] == config->pins[i]) return false;
    }

    return true;
}

static bool has_magic(const uint8_t *page, uint8_t layout_version)
{
    return (memcmp(page, RGBNET_MAGIC, MAGIC_LENGTH) == 0) && (page[MAGIC_LENGTH] == layout_version);
}

static bool read_page(const uint8_t *page, configuration *config)
{
    if (!has_magic(page, LAYOUT_VERSION)) return false;
    if (page[MAGIC_LENGTH + 1] != CONFIGURATION_CHANNELS) return false;
    if (page[LAYOUT_SIZE] != crc(page, LAYOUT_SIZE)) return false;

    configuration read;
    const uint8_t *channels = page + MAGIC_LENGTH + 2;
    for (int i = 0; i < CONFIGURATION_CHANNELS; i++)
    {
        const uint8_t *channel = channels + (3 * i);
        read.led_counts[i] = (uint16_t)(channel[0] | ((uint16_t)channel[1] << 8));
        read.pins[i] = channel[2];
    }

    if (!configuration_is_valid(&read)) return false;

    *config = read;
    return true;
}

// v1 stored whatever it got, so the pins are checked like any others
static bool read_v1_page(const uint8_t *page, configuration *config)
{
    if (!has_magic(page, V1_LAYOUT_VERSION)) return false;

    configuration read;
    for (int i = 0; i < CONFIGURATION_CHANNELS; i++)
    {
        read.led_counts[i] = page[MAGIC_LENGTH + 1 + i];
        read.pins[i] = page[MAGIC_LENGTH + 1 + CONFIGURATION_CHANNELS + i];
    }

    if (!configuration_is_valid(&read)) return false;

    *config = read;
    return true;
}

configuration_source configuration_load(configuration *config, const uint8_t *page, const uint8_t *v1_page)
{
    if (read_page(page, config)) return CONFIGURATION_SAVED;
    if (read_v1_page(v1_page, config)) return CONFIGURATION_MIGRATED;

    configuration_default(config);
    return CONFIGURATION_DEFAULT;
}

void configuration_write(const configuration *config, uint8_t *page)
{
    // erased flash
    memset(page, 0xFF, CONFIGURATION_PAGE_SIZE);

    memcpy(page, RGBNET_MAGIC, MAGIC_LENGTH);
    page[MAGIC_LENGTH] = LAYOUT_VERSION;
    page[MAGIC_LENGTH + 1] = CONFIGURATION_CHANNELS;

    uint8_t *channels = page + MAGIC_LENGTH + 2;
    for (int i = 0; i < CONFIGURATION_CHANNELS; i++)
    {
        uint8_t *channel = channels + (3 * i);
        channel[0] = (uint8_t)config->led_counts[i];
        channel[1] = (uint8_t)(config->led_counts[i] >> 8);
        channel[2] = config->pins[i];
    }

    page[LAYOUT_SIZE] = crc(page, LAYOUT_SIZE);
}

#if (LAYOUT_SIZE + 1) > CONFIGURATION_PAGE_SIZE
#error The configuration has to fit into a page!
#endif

#if CONFIGURATION_CHANNELS > RGBNET_MAX_CHANNELS
#error The protocol addresses up to RGBNET_MAX_CHANNELS channels!
#endif
