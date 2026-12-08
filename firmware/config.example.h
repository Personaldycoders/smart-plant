#ifndef CONFIG_H
#define CONFIG_H

// WiFi credentials
const char* WIFI_SSID = "your_wifi_ssid";
const char* WIFI_PASS = "your_wifi_password";

// Server URL
const char* SERVER_URL = "https://iot.idycoders.xyz";

// Device token - must match DEVICE_TOKEN in web/.env
const char* DEVICE_TOKEN = "";

// Pump safety constants
const unsigned long MAX_PUMP_SECONDS = 60;
const unsigned long PUMP_COOLDOWN_SECONDS = 300;
const unsigned long MAX_MANUAL_PUMP_SECONDS = 300;
const bool RELAY_ACTIVE_LOW = true;
const int SOIL_MOISTURE_THRESHOLD_HIGH = 60;

// Soil moisture calibration values
// These must be calibrated! Measure ADC values when sensor is in air (dry) and in water (wet)
// Skala umum sensor ini: basah = angka kecil, kering = angka besar
const int SOIL_DRY_RAW = 500;   // Nilai ADC saat kering (tentukan secara empiris)
const int SOIL_WET_RAW = 300;   // Nilai ADC saat basah (tentukan secara empiris)

// Bacaan ADC di luar rentang ini dianggap tidak valid (kabel lepas / gangguan)
const int SOIL_RAW_MIN = 40;
const int SOIL_RAW_MAX = 1000;

// Mode default: AUTO
const bool DEFAULT_MODE = true;

// Debug mode
const bool DEBUG = true;

#endif // CONFIG_H
