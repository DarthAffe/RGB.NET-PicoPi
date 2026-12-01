#ifndef CONFIGURATION_H
#define CONFIGURATION_H

/*
 * The configuration of the channels as it's stored in flash. It doesn't need the pico-sdk, so the tests run it on the host.
 *
 * Layout 2: "RGB.NET", layout version (2), channel count, per channel: LED count (2, little endian), pin, CRC-8 of everything before.
 * Layout 1 is the one of firmware v1: "RGB.NET", 1, the LED count of every channel (1), the pin of every channel.
 */

#include <stdbool.h>
#include <stdint.h>

#define CONFIGURATION_CHANNELS 8
#define CONFIGURATION_MAX_LEDS 2048
#define CONFIGURATION_MAX_PIN 29

// a flash page, the configuration is written as one
#define CONFIGURATION_PAGE_SIZE 256

typedef struct configuration
{
    uint16_t led_counts[CONFIGURATION_CHANNELS];
    uint8_t pins[CONFIGURATION_CHANNELS];
} configuration;

typedef enum configuration_source
{
    CONFIGURATION_SAVED,
    CONFIGURATION_MIGRATED,
    CONFIGURATION_DEFAULT
} configuration_source;

/*
 * Gets the configuration of a fresh Pico.
 */
void configuration_default(configuration *config);

/*
 * Returns true if the specified GPIO can drive a channel.
 */
bool configuration_is_valid_pin(uint8_t pin);

/*
 * Returns true if every LED count fits and every pin is valid and used once.
 */
bool configuration_is_valid(const configuration *config);

/*
 * Reads the stored configuration from its page, or migrates the one of firmware v1 from its page.
 * If neither holds a valid configuration it's the default one.
 */
configuration_source configuration_load(configuration *config, const uint8_t *page, const uint8_t *v1_page);

/*
 * Writes the specified configuration into a page of CONFIGURATION_PAGE_SIZE bytes.
 */
void configuration_write(const configuration *config, uint8_t *page);

#endif
