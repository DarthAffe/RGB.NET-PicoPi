// The tests of the stored configuration. They run on the host under the sanitizers, see CMakeLists.txt.

#include <stdio.h>
#include <string.h>

#include "configuration.h"
#include "rgbnet_protocol.h"

//#### HELPERS ####

static int _failures;

#define CHECK(condition)                                                \
    do                                                                  \
    {                                                                   \
        if (!(condition))                                               \
        {                                                               \
            printf("%s:%d: %s\n", __FILE__, __LINE__, #condition);      \
            _failures++;                                                \
        }                                                               \
    } while (0)

// erased flash
static uint8_t _page[CONFIGURATION_PAGE_SIZE];
static uint8_t _v1_page[CONFIGURATION_PAGE_SIZE];

static void erase(void)
{
    memset(_page, 0xFF, sizeof(_page));
    memset(_v1_page, 0xFF, sizeof(_v1_page));
}

static configuration sample(void)
{
    configuration config = {{2048, 0, 1, 300, 0, 0, 0, 60}, {0, 1, 2, 3, 26, 27, 28, 29}};
    return config;
}

static bool equals(const configuration *a, const configuration *b)
{
    return (memcmp(a->led_counts, b->led_counts, sizeof(a->led_counts)) == 0) && (memcmp(a->pins, b->pins, sizeof(a->pins)) == 0);
}

// the CRC at its place after something in the layout was changed on purpose
static void seal(uint8_t *page)
{
    uint8_t crc = 0;
    for (int i = 0; i < 33; i++)
        crc = rgbnet_crc8(crc, page[i]);
    page[33] = crc;
}

// a page firmware v1 wrote
static void write_v1(const uint8_t *led_counts, const uint8_t *pins)
{
    memset(_v1_page, 0, sizeof(_v1_page));
    memcpy(_v1_page, "RGB.NET\x01", 8);
    memcpy(_v1_page + 8, led_counts, CONFIGURATION_CHANNELS);
    memcpy(_v1_page + 8 + CONFIGURATION_CHANNELS, pins, CONFIGURATION_CHANNELS);
}

//#### TESTS ####

static void a_fresh_pico_has_one_channel(void)
{
    erase();

    configuration config;
    CHECK(configuration_load(&config, _page, _v1_page) == CONFIGURATION_DEFAULT);
    CHECK(config.led_counts[0] == 255);
    CHECK(config.pins[0] == 8);
    for (int i = 1; i < CONFIGURATION_CHANNELS; i++)
    {
        CHECK(config.led_counts[i] == 0);
        CHECK(config.pins[i] == 8 + i);
    }

    CHECK(configuration_is_valid(&config));
}

static void a_written_configuration_is_loaded(void)
{
    erase();
    configuration written = sample();
    configuration_write(&written, _page);

    configuration config;
    CHECK(configuration_load(&config, _page, _v1_page) == CONFIGURATION_SAVED);
    CHECK(equals(&config, &written));
}

static void the_layout_stays_the_same(void)
{
    configuration written = sample();
    configuration_write(&written, _page);

    static const uint8_t expected[] = {
        'R', 'G', 'B', '.', 'N', 'E', 'T', 2, 8,
        0x00, 0x08, 0, 0x00, 0x00, 1, 0x01, 0x00, 2, 0x2C, 0x01, 3,
        0x00, 0x00, 26, 0x00, 0x00, 27, 0x00, 0x00, 28, 0x3C, 0x00, 29};
    CHECK(memcmp(_page, expected, sizeof(expected)) == 0);

    uint8_t crc = 0;
    for (size_t i = 0; i < sizeof(expected); i++)
        crc = rgbnet_crc8(crc, expected[i]);
    CHECK(_page[sizeof(expected)] == crc);

    // the rest stays erased
    for (size_t i = sizeof(expected) + 1; i < sizeof(_page); i++)
        CHECK(_page[i] == 0xFF);
}

static void the_configuration_of_v1_is_migrated(void)
{
    erase();

    // the defaults of v1
    static const uint8_t led_counts[] = {255, 255, 255, 255, 255, 255, 255, 255};
    static const uint8_t pins[] = {8, 9, 10, 11, 12, 13, 14, 15};
    write_v1(led_counts, pins);

    configuration config;
    CHECK(configuration_load(&config, _page, _v1_page) == CONFIGURATION_MIGRATED);
    for (int i = 0; i < CONFIGURATION_CHANNELS; i++)
    {
        CHECK(config.led_counts[i] == 255);
        CHECK(config.pins[i] == pins[i]);
    }
}

static void a_saved_configuration_wins_over_the_one_of_v1(void)
{
    erase();

    static const uint8_t led_counts[] = {10, 10, 10, 10, 10, 10, 10, 10};
    static const uint8_t pins[] = {8, 9, 10, 11, 12, 13, 14, 15};
    write_v1(led_counts, pins);

    configuration written = sample();
    configuration_write(&written, _page);

    configuration config;
    CHECK(configuration_load(&config, _page, _v1_page) == CONFIGURATION_SAVED);
    CHECK(equals(&config, &written));
}

static void invalid_pins_of_v1_are_not_taken(void)
{
    static const uint8_t led_counts[] = {30, 0, 0, 0, 0, 0, 0, 0};

    // the config tool took any byte
    static const uint8_t too_high[] = {30, 9, 10, 11, 12, 13, 14, 15};
    static const uint8_t twice[] = {8, 8, 10, 11, 12, 13, 14, 15};
    const uint8_t *invalid[] = {too_high, twice};

    for (int i = 0; i < 2; i++)
    {
        erase();
        write_v1(led_counts, invalid[i]);

        configuration config;
        CHECK(configuration_load(&config, _page, _v1_page) == CONFIGURATION_DEFAULT);
        CHECK(config.led_counts[0] == 255);
    }
}

static void a_broken_page_is_not_taken(void)
{
    configuration written = sample();
    configuration defaults;
    configuration_default(&defaults);

    // a byte changed, still valid but the CRC doesn't fit
    erase();
    configuration_write(&written, _page);
    _page[18] ^= 0x01;
    configuration config;
    CHECK(configuration_load(&config, _page, _v1_page) == CONFIGURATION_DEFAULT);
    CHECK(equals(&config, &defaults));

    // another layout
    erase();
    configuration_write(&written, _page);
    _page[7] = 3;
    seal(_page);
    CHECK(configuration_load(&config, _page, _v1_page) == CONFIGURATION_DEFAULT);

    // another channel count
    erase();
    configuration_write(&written, _page);
    _page[8] = 4;
    seal(_page);
    CHECK(configuration_load(&config, _page, _v1_page) == CONFIGURATION_DEFAULT);

    // another magic
    erase();
    configuration_write(&written, _page);
    _page[0] = 'r';
    seal(_page);
    CHECK(configuration_load(&config, _page, _v1_page) == CONFIGURATION_DEFAULT);
}

static void an_invalid_configuration_is_not_taken(void)
{
    configuration too_many_leds = sample();
    too_many_leds.led_counts[3] = CONFIGURATION_MAX_LEDS + 1;

    configuration pin_too_high = sample();
    pin_too_high.pins[7] = CONFIGURATION_MAX_PIN + 1;

    configuration pin_twice = sample();
    pin_twice.pins[7] = pin_twice.pins[0];

    const configuration *invalid[] = {&too_many_leds, &pin_too_high, &pin_twice};
    for (int i = 0; i < 3; i++)
    {
        CHECK(!configuration_is_valid(invalid[i]));

        // even with a fitting CRC
        erase();
        configuration_write(invalid[i], _page);

        configuration config;
        CHECK(configuration_load(&config, _page, _v1_page) == CONFIGURATION_DEFAULT);
    }
}

static void the_pins_of_the_rp2040_are_valid(void)
{
    for (int pin = 0; pin <= 255; pin++)
        CHECK(configuration_is_valid_pin((uint8_t)pin) == (pin <= 29));
}

int main(void)
{
    a_fresh_pico_has_one_channel();
    a_written_configuration_is_loaded();
    the_layout_stays_the_same();
    the_configuration_of_v1_is_migrated();
    a_saved_configuration_wins_over_the_one_of_v1();
    invalid_pins_of_v1_are_not_taken();
    a_broken_page_is_not_taken();
    an_invalid_configuration_is_not_taken();
    the_pins_of_the_rp2040_are_valid();

    if (_failures > 0)
    {
        printf("%d checks failed\n", _failures);
        return 1;
    }

    printf("All checks passed\n");
    return 0;
}
