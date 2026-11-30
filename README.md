# BoatSafety

BoatSafety is an embedded systems course project for a model boat. An ESP32 reads two float switches, an MPU6050, an MQ-2, a DHT11 and a GPS receiver. It controls the pump and local alarm, and sends telemetry to a shore station over point-to-point LoRa at 433 MHz.

![Top view of the assembled BoatSafety prototype with the water tray, float switches, pump hose and electronics enclosure](docs/media/boat-prototype.jpg)

[Watch the 11-second bench demo](docs/media/bench-demo.mp4) · [KiCad project and connector map](hardware/) · [Mechanical CAD and PLA print files](mechanical/)

## How it works

    Sensors → boat ESP32 → LoRa → shore ESP32 → USB Serial → local dashboard
                  └→ pump, LED and buzzer

- **Water:** In AUTO mode, either float can command the pump on. The higher float can raise a separate warning. With the boat near level, a wet high float and dry low float indicate inconsistent inputs. The dashboard displays the pump command.
- **Motion:** The boat filters accelerometer readings and requires a sustained heel before alerting. A different threshold clears the alert so it does not flicker near the trigger angle.
- **Link:** The shore ESP32 decodes BS6 and sends newline-delimited JSON over USB. The dashboard shows stale and lost telemetry, keeps an event history, and exports CSV. Local pump and alarm logic runs on the boat.

## Run

Requires Node.js 24+, Python 3 and a C++17 compiler available as `g++` or `$CXX`. PlatformIO is required for firmware builds. To run the host checks without the boat or radio:

~~~sh
python scripts/check.py
~~~

Build the two firmware targets:

~~~sh
pio run -d esp32_test -e esp32dev -e shore
~~~

`esp32dev` is the boat and `shore` is the receiver. Use the corresponding PlatformIO environment when flashing each board. Start the dashboard locally with `node dashboard/server.mjs`, open `http://127.0.0.1:4173` in a Chromium browser with Web Serial, create a local account and connect the shore ESP32 at 115200 baud.

## Bench evidence

| Observed on the prototype | Still to measure |
| --- | --- |
| A held heel triggered a warning on the shore dashboard. | False alerts in real waves and detection latency. |
| The SOS button lit the boat indicator and the request appeared on the dashboard. | Delivery reliability at different shore distances. |
| Water left the tray through the pump hose into a bottle. | Flow rate, supply voltage during pump startup and the complete automatic start/stop cycle. |

Software checks use controlled inputs. The model and thresholds are for a course prototype.

## Project credit

Developed as a group project for the Embedded Systems Design course at the University of Information Technology, VNU-HCM. Portfolio repository maintained by Nguyen Trung Kien. The first commits import the course prototype, followed by changes made to make it build and test from a fresh clone. Third-party notices remain with the bundled assets and KiCad libraries.
