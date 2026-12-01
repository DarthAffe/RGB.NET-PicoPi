# RGB.NET-PicoPi
Firmware for the Raspberry Pi Pico (RP2040) to be used with [RGB.NET](https://github.com/DarthAffe/RGB.NET).


For precompiled binaries check https://github.com/DarthAffe/RGB.NET-PicoPi/releases

## How to use
1. Load the Pico in boot-mode (pressing the small button on startup) and copy the firmware file (RGB.NET.uf2) onto it.
2. The Pico restarts with one channel of 255 LEDs on GPIO 8. Configure the amount of leds of each channel (set channels to 0 if unused) and if needed the used pins on the [configuration page](https://darthaffe.github.io/RGB.NET-PicoPi/).
   It needs a browser with WebHID (Chrome, Edge or Opera on a desktop computer). The Pico stores the configuration and restarts with it, RGB.NET finds it again with the new channels.
3. The configuration page can test the channels with a color and brightness, animations, a color order check and an LED count check (first LED green, every 10th white, last red). Close RGB.NET meanwhile, it sets its own colors.

Firmware v2 talks the protocol v2 of RGB.NET and needs an RGB.NET version that supports it. The configuration of firmware v1 is taken over.

A channel can have up to 2048 LEDs, the pins are GPIO 0 to 29 and every pin can only be used by one channel.  
All channels change at the same time. The LEDs are off while the PC sleeps.

The Pico has a HID-endpoint and a Bulk-endpoint (better performance for higher amounts of leds). Both work without installing a driver, on windows the Bulk-endpoint uses WinUSB.  
If you installed a driver for the Bulk-endpoint with Zadig for firmware v1, uninstall it in the device manager ("Delete the driver software for this device") and replug the Pico.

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

The configuration page is in `docs`, GitHub Pages publishes it. It talks the protocol in `docs/protocol.js`, its tests run with node against the bytes the tests of RGB.NET check:
```
RGBNET_VECTORS=<RGB.NET>/Tests/Firmware/rgbnet_vectors.h node --test Tests/Web
```
WebHID only works on https or localhost, to try the page locally serve the folder, for example with `python -m http.server -d docs`.
