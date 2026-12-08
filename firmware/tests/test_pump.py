#!/usr/bin/env python3
"""Run the firmware's sensor and pump functions with simulated hardware."""

from pathlib import Path
import re
import subprocess
import tempfile


FIRMWARE_DIR = Path(__file__).resolve().parents[1]
source = (FIRMWARE_DIR / "smart.ino").read_text()
config = (FIRMWARE_DIR / "config.example.h").read_text()


def function(name):
    match = re.search(rf"^(?:void|int) {name}\([^\n]*\) \{{", source, re.M)
    if match is None:
        raise RuntimeError(f"Missing firmware function: {name}")
    end = match.end()
    depth = 1
    while depth:
        depth += (source[end] == "{") - (source[end] == "}")
        end += 1
    return source[match.start():end]


state = source[source.index("bool pumpState ="):source.index("void setPump(")]
functions = "\n".join(function(name) for name in (
    "setPump", "setMode", "mapSoilRawToPercent", "readSensors", "managePump"
))

stubs = r'''
#include <algorithm>
#include <cmath>
#include <iostream>
#include <stdexcept>
#include <string>
#include "config.h"
using std::isnan;
constexpr int LOW = 0;
constexpr int HIGH = 1;
constexpr int RELAY_PIN = 14;
unsigned long fakeNow = 0;
int fakeRaw = 0;
int relayOutput = HIGH;
unsigned long millis() { return fakeNow; }
void digitalWrite(int, int value) { relayOutput = value; }
int readSoilRaw() { return fakeRaw; }
long map(long value, long fromLow, long fromHigh, long toLow, long toHigh) {
    return (value - fromLow) * (toHigh - toLow) / (fromHigh - fromLow) + toLow;
}
int constrain(int value, int low, int high) {
    return std::max(low, std::min(value, high));
}
struct String {
    String(float) {}
    String(const char*) {}
};
struct {
    float readTemperature() { return 33.0f; }
    float readHumidity() { return 71.6f; }
} dht;
struct {
    template<class T> void print(const T&) {}
    template<class T> void println(const T&) {}
} Serial;
'''

tests = r'''
void check(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}
void reset() {
    fakeNow = 0;
    fakeRaw = 0;
    relayOutput = HIGH;
    pumpState = false;
    modeAuto = true;
    pumpLastOnTime = pumpLastOffTime = manualPumpEndTime = 0;
    hasPumpRun = false;
    soilValid = false;
    soilPercent = lastSoilRaw = 0;
    consecutiveDryReadings = 0;
}
void sample(int raw, unsigned long elapsed = SENSOR_INTERVAL) {
    fakeNow += elapsed;
    fakeRaw = raw;
    readSensors();
    managePump();
}
int main() {
    reset();
    sample(500);
    check(!pumpState, "First raw 500 reading must wait");
    for (int i = 0; i < 10; ++i) managePump();
    check(!pumpState, "Repeated pump checks must not count as new readings");
    sample(500);
    check(pumpState && relayOutput == LOW, "Second raw 500 reading must start pump");

    reset();
    sample(591);
    check(!pumpState, "First reading from masalah.md must wait");
    sample(590);
    check(pumpState, "591 then 590 must start watering");

    reset();
    sample(499);
    sample(499);
    check(!pumpState, "Below 500 must never trigger watering");
    sample(500);
    sample(499);
    sample(500);
    check(!pumpState, "Wet reading must break dry confirmation");
    sample(500);
    check(pumpState, "Two fresh dry readings must trigger watering");

    for (int invalidRaw : {0, 1001}) {
        reset();
        sample(590);
        sample(invalidRaw);
        sample(590);
        check(!pumpState, "Invalid reading must break dry confirmation");
        sample(590);
        check(pumpState, "Valid dry readings after invalid sample must recover");
    }

    reset();
    sample(500);
    setMode(false);
    sample(590);
    sample(590);
    check(!pumpState, "Manual mode must not water automatically");
    setMode(true);
    sample(590);
    check(!pumpState, "Mode change must require fresh confirmation");
    sample(590);
    check(pumpState, "Auto mode must water after two fresh readings");
    setMode(true);
    check(pumpState, "Polling unchanged AUTO mode must not stop watering");

    sample(261);
    check(!pumpState && relayOutput == HIGH, "Wet soil must stop automatic watering");
    sample(590);
    sample(590);
    check(!pumpState, "Two dry readings must still respect cooldown");
    for (int i = 0; i < 10; ++i) sample(590);
    check(consecutiveDryReadings == SOIL_DRY_READINGS_REQUIRED,
          "Dry confirmation must saturate during cooldown");
    fakeNow = pumpLastOffTime + PUMP_COOLDOWN_SECONDS * 1000UL - 1;
    readSensors();
    managePump();
    check(!pumpState, "Pump must not start before cooldown ends");
    ++fakeNow;
    readSensors();
    managePump();
    check(pumpState, "Confirmed dry soil must restart once cooldown ends");

    reset();
    sample(590);
    sample(590);
    sample(0, MAX_PUMP_SECONDS * 1000UL - 1);
    check(pumpState, "Automatic duration must not expire early");
    sample(0, 1);
    check(!pumpState, "Maximum duration must stop pump even with invalid sensor");
    check(consecutiveDryReadings == 0, "Stopping must clear confirmation");

    for (bool autoMode : {false, true}) {
        reset();
        setMode(autoMode);
        sample(500);
        setPump(true);
        manualPumpEndTime = fakeNow + 120000UL;
        sample(261, 60000UL);
        check(pumpState, "Manual watering must retain its requested duration in both modes");
        fakeNow = manualPumpEndTime - 1;
        managePump();
        check(pumpState, "Manual watering must not expire early");
        ++fakeNow;
        managePump();
        check(!pumpState && manualPumpEndTime == 0, "Manual watering must stop on deadline");
        sample(590);
        check(!pumpState, "Manual watering must not leave stale dry confirmation");
    }
    std::cout << "PASS: threshold, fresh samples, reset, mode, wet stop, cooldown, duration, manual\n";
}
'''

with tempfile.TemporaryDirectory(prefix="smart-plant-pump-") as directory:
    path = Path(directory)
    cpp = path / "pump_test.cpp"
    cpp.write_text(stubs + state + functions + tests)
    variants = {
        "example calibration": config,
        "user calibration (dry 525, wet 450)": re.sub(
            r"const int SOIL_WET_RAW = \d+;", "const int SOIL_WET_RAW = 450;",
            re.sub(r"const int SOIL_DRY_RAW = \d+;", "const int SOIL_DRY_RAW = 525;", config)
        ),
    }
    for label, variant in variants.items():
        (path / "config.h").write_text(variant)
        binary = path / "pump_test"
        subprocess.run([
            "g++", "-std=c++11", "-Wall", "-Wextra", "-Werror",
            str(cpp), "-o", str(binary)
        ], check=True)
        print(label, flush=True)
        subprocess.run([str(binary)], check=True)
