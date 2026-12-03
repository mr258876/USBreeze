# USBreeze

A STM32F103-based USB PWM fan controller for PCs with RGB/ARGB lighting support (Windows 11 Dynamic Lighting).  

> [!WARNING]
> 🚧🚧 PROJECT UNDER CONSTRUCTION 🚧🚧 – use at your own risk.

## Features

- 8× PWM fan channels with RPM monitoring
- Offline fan control using the STM32 on-chip temperature sensor and customizable fan curves (works without host software)
- HID LampArray–implemented ARGB control; compatible with Windows 11 Dynamic Lighting
- 3 configurable ARGB channels, supporting up to 256 LEDs in total

## Supported Hardware

- The **USBreeze board**
- Any **STM32F103 (C6T6 or above)** dev board

See the [hardware README](Hardware/Readme.md) for pinouts and board details.

## Firmware
- **Toolchain/IDE**: Keil MDK-ARM v5.30.0.0
- **How to build**: See [Firmware Readme](Firmware/README.md)

## Using USBreeze

### Browser Configuration

The `web-configurator` branch includes a responsive Material Design 3 settings page at the repository root. It uses WebHID to read RPM, PWM, and the STM32's internal temperature, and to edit and save a fan's offline curve.

Start a local static server from the branch's root directory.

```sh
python3 -m http.server 3000 --bind 127.0.0.1
```

1. Open `http://localhost:3000/` in desktop Chrome or Edge. Use HTTPS if hosting the page remotely.
2. Plug in USBreeze, select **Connect device (连接设备)**, and choose the controller in the browser's device picker.
3. Select a fan, edit its temperature and PWM points, and choose **Save to device (保存到设备)**. The page checks the curve by reading it back before requesting a Flash save.

The page opens in demo mode with sample curves. Device curves use the STM32's internal temperature and take effect when the device controls the fan. If FanControl is updating the same controller while the page is reading reports, close FanControl and reconnect.

Use the firmware from this branch for complete HID0 feature responses. See the [firmware README](Firmware/README.md#usbreeze-webhid-interface) for the configuration interface and report sizes. To verify Flash persistence, power-cycle the board and read the curve again.

### Lighting Control

#### Basic Controls

Control lighting from **Settings -> Personalization -> Dynamic lighting** (effects, brightness, color).

> [!Note]
> Only Windows 11 Dynamic Lighting tested so far. Effects on other platforms are not guaranteed.

#### Channel Configurations

- TODO

### Fan Control

#### Basic Controls

Conrtols using [FanControl](https://github.com/Rem0o/FanControl.Releases) is recommended.

Install both FanControl and [FanControl.USBreeze](https://github.com/mr258876/FanControl.USBreeze) plugin, and you're good to go!

#### Offline Fan Curve Configurations

Use the [browser configuration page](#browser-configuration) to set the offline curve for each PWM fan channel.

## License

See [LICENSE](LICENSE)

This repository contains hardware design files and firmware source code released
under different licenses. Unless a file states otherwise via an
SPDX-License-Identifier, the following defaults apply:

1) Hardware/  (schematics, PCB layout, BOM, fabrication/mechanical sources)
   - License: [CERN Open Hardware Licence v2 – Weakly Reciprocal](LICENSES/CERN-OHL-W-2.0.txt)
   - SPDX: CERN-OHL-W-2.0
   - Notes: Keep copyright and license notices. When you distribute products or
          outputs based on modified hardware, provide the "source" as defined
          by the licence and include the Source Location.

2) Firmware/  (software/firmware source code)
   - License: [MIT License](LICENSES/MIT.txt)
   - SPDX: MIT

3) FanControl.USBreeze/  (software source code)
   - License: MIT License
   - SPDX: MIT
   - Notes: see [FanControl.USBreeze](https://github.com/mr258876/FanControl.USBreeze) repository.

Copyright © 2025 mr258876
