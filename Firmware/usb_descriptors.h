#ifndef USB_DESCRIPTORS_H
#define USB_DESCRIPTORS_H

#include <stdint.h>

/*
 * Sets the serial number the Pico reports to the specified id (up to 8 bytes) as hex. It has to be set before USB starts.
 */
void usb_set_serial_number(const uint8_t *id, uint8_t length);

#endif
