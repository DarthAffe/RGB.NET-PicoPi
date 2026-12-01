# RGB.NET-PicoPi
Firmware for the Raspberry Pi Pico (RP2040) to be used with [RGB.NET](https://github.com/DarthAffe/RGB.NET).


For precompiled binaries check https://github.com/DarthAffe/RGB.NET-PicoPi/releases

## How to use
1. Load the Pico in boot-mode (pressing the small button on startup) and copy the firmware file (RGB.NET.uf2) onto it.
2. The Pico restarts with one channel of 255 LEDs on GPIO 8. Configure the amount of leds of each channel (set channels to 0 if unused) and if needed the used pins.
   The Pico stores the configuration and restarts with it.

Firmware v2 talks the protocol v2 of RGB.NET and needs an RGB.NET version that supports it. The configuration of firmware v1 is taken over.  
The Config-tool in this repository only works with firmware v1.

A channel can have up to 2048 LEDs, the pins are GPIO 0 to 29 and every pin can only be used by one channel.

The HID-endpoint is usable with default drivers on windows, if you want to use the Bulk-endpoint (better performance for higher amounts of leds) you need to install the libusb driver for it using Zadig (https://zadig.akeo.ie/).
libusb-win32 works best for me, but the others should work too.

If you're using linux you'll likely need to run applications using this device as root. This can be prevented by changing the read/write permissions of the PicoPi-Device by adding a new udev-rule (for example `85-rgbnet.rules`) in your udev rules directory (most likely something like `/etc/udev/rules.d` containing this single line:   
`SUBSYSTEMS=="usb", ATTRS{idVendor}=="1209", ATTRS{idProduct}=="2812", MODE="666"`

## Building
Building the firmware requires the [pico sdk](https://github.com/raspberrypi/pico-sdk) 2.3.1 and the Arm GNU toolchain.  
With the Raspberry Pi Pico extension for VS Code both are taken from it, else the path of the pico sdk is taken from the environment variable `PICO_SDK_PATH` and the toolchain has to be on the path.
```
cmake -S Firmware -B build
cmake --build build
```

The parts of the firmware that don't need the pico sdk have tests that run on the PC:
```
cmake -S Tests -B build/tests
cmake --build build/tests --config Release
ctest --test-dir build/tests -C Release --output-on-failure
```

`Firmware/rgbnet_protocol.h` and `Firmware/rgbnet_protocol.c` are a copy of the ones in RGB.NET (`RGB.NET.Devices.WS281X/Sketches/RGB.NET_Arduino`), the build checks that they are the same.
