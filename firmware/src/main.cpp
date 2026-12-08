#include <Arduino.h>
#include <ESP8266WiFi.h>
#include <ESP8266HTTPClient.h>
#include <WiFiClientSecureBearSSL.h>
#include <ESP8266WebServer.h>
#include <DNSServer.h>
#include <EEPROM.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <DHT.h>

#include "config.h"

// ==================================================
// PIN CONFIGURATION - ESP8266 NODEMCU
// ==================================================

#define DHT_PIN 2              // D4 = GPIO2
#define DHT_TYPE DHT22         // Ganti DHT22 jika menggunakan DHT11

#define SOIL_ANALOG_PIN A0

#define LCD_SDA 4              // D2 = GPIO4
#define LCD_SCL 5              // D1 = GPIO5

#define RELAY_PIN 14           // D5 = GPIO14

#define PORTAL_BUTTON_PIN 0    // D3 = GPIO0 (tombol FLASH)
#define PORTAL_HOLD_MS 3000    // tahan 3 detik untuk membuka Setup WiFi

// ==================================================
// OBJECT INITIALIZATION
// ==================================================

DHT dht(DHT_PIN, DHT_TYPE);
LiquidCrystal_I2C lcd(0x3F, 16, 2);

ESP8266WebServer server(80);
DNSServer dnsServer;

// ==================================================
// WIFI STORAGE (EEPROM)
// ==================================================

#define EEPROM_MAGIC 0x53504C41UL   // penanda data valid

struct WifiCreds {
  uint32_t magic;
  char ssid[33];
  char pass[65];
};

char wifiSsid[33] = "";
char wifiPass[65] = "";

void loadWifiCreds() {
  WifiCreds stored;
  EEPROM.get(0, stored);
  stored.ssid[sizeof(stored.ssid) - 1] = '\0';
  stored.pass[sizeof(stored.pass) - 1] = '\0';

  if (stored.magic == EEPROM_MAGIC && stored.ssid[0] != '\0') {
    strncpy(wifiSsid, stored.ssid, sizeof(wifiSsid) - 1);
    strncpy(wifiPass, stored.pass, sizeof(wifiPass) - 1);
  } else {
    // Belum pernah diset lewat Setup WiFi: pakai nilai dari config.h
    strncpy(wifiSsid, WIFI_SSID, sizeof(wifiSsid) - 1);
    strncpy(wifiPass, WIFI_PASS, sizeof(wifiPass) - 1);
  }
}

void saveWifiCreds(const char* ssid, const char* pass) {
  WifiCreds c;
  memset(&c, 0, sizeof(c));
  c.magic = EEPROM_MAGIC;
  strncpy(c.ssid, ssid, sizeof(c.ssid) - 1);
  strncpy(c.pass, pass, sizeof(c.pass) - 1);

  EEPROM.put(0, c);
  EEPROM.commit();

  Serial.print("Kredensial WiFi disimpan: ");
  Serial.println(c.ssid);

  loadWifiCreds();
}

// ==================================================
// RUNTIME STATE
// ==================================================

bool pumpState = false;
bool modeAuto = DEFAULT_MODE;

// ==================================================
// WIFI / PORTAL STATE
// ==================================================

bool portalActive = false;          // Setup WiFi (AP) sedang aktif
bool wifiAttemptPending = false;    // sedang menunggu hasil sambung WiFi
bool wifiWasConnected = false;
bool saveRequested = false;         // form Setup WiFi baru dikirim
unsigned long wifiAttemptStart = 0;
unsigned long lastWifiRetry = 0;

bool buttonLatched = false;
unsigned long buttonPressStart = 0;

int lastScanCount = 0;

// ==================================================
// TIMING
// ==================================================

const unsigned long SENSOR_INTERVAL = 2000;
const unsigned long SERVER_INTERVAL = 10000;
const int SOIL_AUTO_START_RAW = 500;
const unsigned int SOIL_DRY_READINGS_REQUIRED = 2;

unsigned long lastSensorRead = 0;
unsigned long lastServerSend = 0;

unsigned long pumpLastOnTime = 0;
unsigned long pumpLastOffTime = 0;

// 0 = tidak ada perintah manual yang sedang berjalan
unsigned long manualPumpEndTime = 0;

bool hasPumpRun = false;

float lastValidTemp = 0.0;
float lastValidHumidity = 0.0;

bool hasValidTemp = false;
bool hasValidHumidity = false;

int soilPercent = 0;
int lastSoilRaw = 0;
bool soilValid = false;
unsigned int consecutiveDryReadings = 0;

// ==================================================
// PUMP CONTROL
// ==================================================

void setPump(bool state) {

  if (state == pumpState) {
    return;
  }

  pumpState = state;
  consecutiveDryReadings = 0;

  if (RELAY_ACTIVE_LOW) {
    digitalWrite(RELAY_PIN, state ? LOW : HIGH);
  } else {
    digitalWrite(RELAY_PIN, state ? HIGH : LOW);
  }

  if (state) {
    pumpLastOnTime = millis();
    hasPumpRun = true;
    Serial.println("POMPA: HIDUP");
  } else {
    pumpLastOffTime = millis();
    Serial.println("POMPA: MATI");
  }
}

// Pindah mode. Pompa selalu dimatikan saat mode berganti supaya tidak ada
// kondisi pompa nyala tanpa batas waktu yang jelas.
void setMode(bool autoMode) {

  if (autoMode == modeAuto) {
    return;
  }

  modeAuto = autoMode;
  consecutiveDryReadings = 0;

  setPump(false);
  manualPumpEndTime = 0;

  Serial.print("Mode changed to: ");
  Serial.println(modeAuto ? "AUTO" : "MANUAL");
}

// ==================================================
// SOIL MOISTURE CONVERSION
// ==================================================

// Median dari beberapa sampel membuang lonjakan ADC sesaat.
int readSoilRaw() {

  const int samples = 9;
  int values[samples];

  for (int i = 0; i < samples; i++) {
    values[i] = analogRead(SOIL_ANALOG_PIN);
    delay(5);
  }

  for (int i = 0; i < samples - 1; i++) {
    for (int j = i + 1; j < samples; j++) {
      if (values[j] < values[i]) {
        int tmp = values[i];
        values[i] = values[j];
        values[j] = tmp;
      }
    }
  }

  return values[samples / 2];
}

int mapSoilRawToPercent(int raw) {

  if (SOIL_DRY_RAW == SOIL_WET_RAW) {
    return 0;
  }

  int percent = map(
    raw,
    SOIL_DRY_RAW,
    SOIL_WET_RAW,
    0,
    100
  );

  return constrain(percent, 0, 100);
}

// ==================================================
// READ SENSORS
// ==================================================

void readSensors() {

  float temp = dht.readTemperature();
  float humidity = dht.readHumidity();

  int soilRaw = readSoilRaw();

  if (!isnan(temp)) {
    lastValidTemp = temp;
    hasValidTemp = true;
  }

  if (!isnan(humidity)) {
    lastValidHumidity = humidity;
    hasValidHumidity = true;
  }

  lastSoilRaw = soilRaw;
  soilValid = soilRaw >= SOIL_RAW_MIN && soilRaw <= SOIL_RAW_MAX;

  if (soilValid) {
    soilPercent = mapSoilRawToPercent(soilRaw);
  }

  // Hitung hanya bacaan sensor baru, bukan pemanggilan managePump().
  if (modeAuto && !pumpState && manualPumpEndTime == 0 &&
      soilValid && soilRaw >= SOIL_AUTO_START_RAW) {
    if (consecutiveDryReadings < SOIL_DRY_READINGS_REQUIRED) {
      consecutiveDryReadings++;
    }
  } else {
    consecutiveDryReadings = 0;
  }

  Serial.println("======================");

  Serial.print("Temperature: ");
  Serial.println(hasValidTemp ? String(lastValidTemp) : "ERROR");

  Serial.print("Humidity: ");
  Serial.println(hasValidHumidity ? String(lastValidHumidity) : "ERROR");

  Serial.print("Soil Raw: ");
  Serial.println(soilRaw);

  Serial.print("Soil Moisture: ");
  if (soilValid) {
    Serial.print(soilPercent);
    Serial.println("%");
  } else {
    Serial.println("INVALID (cek kabel/tegangan sensor)");
  }

  Serial.print("Mode: ");
  Serial.println(modeAuto ? "AUTO" : "MANUAL");

  if (modeAuto && !pumpState && consecutiveDryReadings > 0) {
    Serial.print("AUTO: konfirmasi tanah kering ");
    Serial.print(consecutiveDryReadings);
    Serial.print("/");
    Serial.println(SOIL_DRY_READINGS_REQUIRED);
  }
}

// ==================================================
// LCD DISPLAY
// ==================================================

void displayOnLCD() {

  // Saat Setup WiFi aktif, LCD bergantian menampilkan info setup
  // dan data sensor, supaya alamat setup selalu terlihat.
  if (portalActive && ((millis() / 4000UL) % 2 == 0)) {
    lcd.setCursor(0, 0);
    lcd.print("Setup WiFi      ");
    lcd.setCursor(0, 1);
    lcd.print("192.168.4.1     ");
    return;
  }

  // Lebar tetap 16 karakter supaya sisa karakter lama tidak tertinggal
  // saat nilai memendek (misal 25.5C menjadi 9.5C).
  char line0[17];
  char line1[17];

  char tempText[8];
  char humText[6];

  if (hasValidTemp) {
    dtostrf(lastValidTemp, 0, 1, tempText);
  } else {
    strcpy(tempText, "ERR");
  }

  if (hasValidHumidity) {
    dtostrf(lastValidHumidity, 0, 0, humText);
  } else {
    strcpy(humText, "ERR");
  }

  char soilText[5];

  if (soilValid) {
    snprintf(soilText, sizeof(soilText), "%3d%%", soilPercent);
  } else {
    strcpy(soilText, " ER");
  }

  snprintf(
    line0,
    sizeof(line0),
    "Tnh:%s T:%sC",
    soilText,
    tempText
  );

  snprintf(
    line1,
    sizeof(line1),
    "Ud:%s%%%s P:%s",
    humText,
    modeAuto ? "A" : "M",
    pumpState ? "ON " : "OFF"
  );

  lcd.setCursor(0, 0);
  lcd.print(line0);

  lcd.setCursor(0, 1);
  lcd.print(line1);
}

// ==================================================
// SEND SENSOR DATA TO SERVER
// ==================================================

void sendSensorData() {

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("Server skipped: WiFi disconnected");
    return;
  }

  BearSSL::WiFiClientSecure client;

  // Untuk pengujian.
  // Produksi sebaiknya gunakan verifikasi sertifikat SSL.
  client.setInsecure();

  HTTPClient http;
  http.setTimeout(5000);

  String url = String(SERVER_URL) + "/api/sensor";

  if (!http.begin(client, url)) {
    Serial.println("HTTP Begin Failed");
    return;
  }

  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Token", DEVICE_TOKEN);

  String tempValue = hasValidTemp
    ? String((int)round(lastValidTemp))
    : "null";

  String humidityValue = hasValidHumidity
    ? String((int)round(lastValidHumidity))
    : "null";

  String json = "{";

  json += "\"suhu\":" + tempValue + ",";
  json += "\"kelembapan_udara\":" + humidityValue + ",";
  json += "\"kelembapan_tanah\":" + String(soilValid ? soilPercent : -1) + ",";
  json += "\"pompa\":" + String(pumpState ? 1 : 0);

  json += "}";

  Serial.println("Sending data...");
  Serial.println(json);

  int httpCode = http.POST(json);

  if (httpCode > 0) {

    Serial.print("HTTP Response: ");
    Serial.println(httpCode);

    Serial.println(http.getString());

  } else {

    Serial.print("HTTP Error: ");
    Serial.println(http.errorToString(httpCode));
  }

  http.end();
}

// ==================================================
// CHECK SERVER COMMANDS
// ==================================================

unsigned long lastControlCheck = 0;
const unsigned long CONTROL_CHECK_INTERVAL = 5000; // Check every 5 seconds

void checkControlCommands() {

  unsigned long currentMillis = millis();

  if (currentMillis - lastControlCheck < CONTROL_CHECK_INTERVAL) {
    return;
  }

  lastControlCheck = currentMillis;

  if (WiFi.status() != WL_CONNECTED) {
    return;
  }

  BearSSL::WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.setTimeout(5000);

  String url = String(SERVER_URL) + "/api/control-status";

  if (!http.begin(client, url)) {
    Serial.println("Control HTTP Begin Failed");
    return;
  }

  http.addHeader("X-Device-Token", DEVICE_TOKEN);

  int httpCode = http.GET();

  if (httpCode == 200) {
    String response = http.getString();
    Serial.println("Control response: " + response);

    // Parse JSON response manually (ArduinoJson would be better but keeping it simple)
    // Expected: {"success":true,"mode":"AUTO","active_command":null,"consumed":false,"pump_state":0}

    // Extract mode
    int modeIndex = response.indexOf("\"mode\":\"");
    if (modeIndex >= 0) {
      modeIndex += 8; // length of "\"mode\":\""
      int modeEnd = response.indexOf("\"", modeIndex);
      if (modeEnd > modeIndex) {
        String mode = response.substring(modeIndex, modeEnd);
        setMode(mode == "AUTO");
      }
    }

    // Check for active manual pump command
    int cmdIndex = response.indexOf("\"active_command\":");
    if (cmdIndex >= 0) {
      // Check if it's not null
      int nullIndex = response.indexOf("null", cmdIndex);
      int braceIndex = response.indexOf("{", cmdIndex);

      if (braceIndex >= 0 && (nullIndex < 0 || braceIndex < nullIndex)) {
        // There's a command object
        int cmdTypeIndex = response.indexOf("\"command\":\"", braceIndex);
        if (cmdTypeIndex >= 0) {
          cmdTypeIndex += 11; // length of "\"command\":\""
          int cmdTypeEnd = response.indexOf("\"", cmdTypeIndex);
          if (cmdTypeEnd > cmdTypeIndex) {
            String command = response.substring(cmdTypeIndex, cmdTypeEnd);
            if (command.startsWith("MANUAL_PUMP_")) {
              // Extract duration
              unsigned long duration = command.substring(12).toInt();
              if (duration > 0 && duration <= MAX_MANUAL_PUMP_SECONDS) {
                // Abaikan kalau perintah manual masih berjalan. Tanpa ini,
                // perintah yang sama bisa terulang tiap polling dan pompa
                // menyala tanpa henti.
                if (manualPumpEndTime == 0) {

                  Serial.print("Manual pump command received: ");
                  Serial.print(duration);
                  Serial.println(" seconds");

                  setPump(true);
                  manualPumpEndTime = millis() + (duration * 1000UL);
                }
              }
            }
          }
        }
      }
    }
  } else if (httpCode > 0) {
    Serial.print("Control HTTP Error: ");
    Serial.println(httpCode);
  } else {
    Serial.print("Control HTTP Failed: ");
    Serial.println(http.errorToString(httpCode));
  }

  http.end();
}

// ==================================================
// PUMP MANAGEMENT
// ==================================================

void managePump() {

  unsigned long currentMillis = millis();

  // Perintah manual berdurasi berlaku di kedua mode dan mengalahkan logika
  // otomatis: selama perintah berjalan, pompa tidak dimatikan oleh ambang
  // kelembapan. Kalau pompa sudah mati karena safety, perintah dibatalkan.
  if (manualPumpEndTime > 0) {

    if (!pumpState) {
      manualPumpEndTime = 0;
    } else if ((long)(currentMillis - manualPumpEndTime) >= 0) {
      setPump(false);
      manualPumpEndTime = 0;
      Serial.println("Manual pump duration completed");
    } else {
      return;
    }
  }

  // Mode AUTO
  if (modeAuto) {

    // Batas durasi tetap berlaku meskipun bacaan sensor tidak valid.
    if (pumpState &&
        currentMillis - pumpLastOnTime >=
        MAX_PUMP_SECONDS * 1000UL) {

      setPump(false);
      Serial.println("PUMP SAFETY: MAX TIME REACHED");
      Serial.println("Cooldown started!");
      return;
    }

    // Bacaan tanah tidak valid: jangan ambil keputusan siram.
    if (!soilValid) {
      consecutiveDryReadings = 0;
      return;
    }

    if (!pumpState && lastSoilRaw >= SOIL_AUTO_START_RAW &&
        consecutiveDryReadings >= SOIL_DRY_READINGS_REQUIRED) {

      bool cooldownFinished =
        !hasPumpRun ||
        currentMillis - pumpLastOffTime >=
        PUMP_COOLDOWN_SECONDS * 1000UL;

      if (cooldownFinished) {
        Serial.println("AUTO: dua bacaan kering terkonfirmasi, mulai siram");
        setPump(true);
      } else {
        unsigned long remainingMs = PUMP_COOLDOWN_SECONDS * 1000UL -
          (currentMillis - pumpLastOffTime);
        Serial.print("AUTO: menunggu cooldown ");
        Serial.print((remainingMs + 999UL) / 1000UL);
        Serial.println(" detik");
      }
    }

    // Tanah sudah cukup basah
    else if (soilPercent > SOIL_MOISTURE_THRESHOLD_HIGH) {

      if (pumpState) {
        setPump(false);
      }
    }

  }

  // Mode MANUAL: pompa hanya dikendalikan perintah server, jadi tidak ada
  // aksi otomatis di sini. Safety batas waktu tetap ditegakkan.
  else {

    if (pumpState &&
        currentMillis - pumpLastOnTime >=
        MAX_PUMP_SECONDS * 1000UL) {

      setPump(false);
      manualPumpEndTime = 0;

      Serial.println("PUMP SAFETY: MAX TIME REACHED");
    }
  }
}

// ==================================================
// SETUP WIFI: HALAMAN WEB (AP MODE)
// ==================================================

String htmlEscape(const String& s) {
  String out;
  out.reserve(s.length() + 16);
  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    switch (c) {
      case '&':  out += "&amp;";  break;
      case '<':  out += "&lt;";   break;
      case '>':  out += "&gt;";   break;
      case '"':  out += "&quot;"; break;
      case '\'': out += "&#39;";  break;
      default:   out += c;
    }
  }
  return out;
}

void scanNetworksNow() {
  WiFi.scanDelete();
  lastScanCount = WiFi.scanNetworks();
  if (lastScanCount < 0) {
    lastScanCount = 0;
  }
  Serial.print("Jaringan ditemukan: ");
  Serial.println(lastScanCount);
}

void handleRoot() {
  String html;
  html.reserve(3000);

  html += F("<!DOCTYPE html><html><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            "<title>Setup Smart Plant</title><style>"
            "body{font-family:sans-serif;margin:16px;max-width:420px}"
            "input,select,button{width:100%;padding:10px;margin:6px 0;font-size:16px;box-sizing:border-box}"
            "button{background:#2e7d32;color:#fff;border:0;border-radius:6px}"
            "a{color:#2e7d32}"
            "</style></head><body>");

  html += F("<h2>Setup WiFi Smart Plant</h2>");

  html += F("<p>Status: ");
  if (WiFi.status() == WL_CONNECTED) {
    html += F("terhubung ke <b>");
    html += htmlEscape(WiFi.SSID());
    html += F("</b>");
  } else {
    html += F("belum terhubung");
    if (wifiSsid[0] != '\0') {
      html += F(" (mencoba: ");
      html += htmlEscape(String(wifiSsid));
      html += F(")");
    }
  }
  html += F("</p>");

  html += F("<form method='POST' action='/save'>");
  html += F("<label>Pilih jaringan WiFi</label><select name='ssid'>");
  html += F("<option value=''>-- pilih --</option>");

  for (int i = 0; i < lastScanCount; i++) {
    String name = WiFi.SSID(i);
    if (name.length() == 0) {
      continue;
    }
    html += F("<option value='");
    html += htmlEscape(name);
    html += F("'>");
    html += htmlEscape(name);
    html += F(" (");
    html += String(WiFi.RSSI(i));
    html += F(" dBm");
    if (WiFi.encryptionType(i) != ENC_TYPE_NONE) {
      html += F(", terkunci");
    }
    html += F(")</option>");
  }

  html += F("</select>");
  html += F("<label>Atau ketik nama WiFi (SSID)</label>"
            "<input name='ssid_manual' maxlength='32' placeholder='kosongkan jika pilih dari daftar'>");
  html += F("<label>Password WiFi</label>"
            "<input type='password' name='pass' maxlength='64' placeholder='kosongkan jika jaringan terbuka'>");
  html += F("<button type='submit'>Simpan dan Sambungkan</button></form>");
  html += F("<p><a href='/scan'>Scan ulang jaringan</a></p>");
  html += F("</body></html>");

  server.send(200, "text/html", html);
}

void handleSave() {
  String ssid = server.arg("ssid_manual");
  ssid.trim();
  if (ssid.length() == 0) {
    ssid = server.arg("ssid");
  }
  String pass = server.arg("pass");

  if (ssid.length() == 0 || ssid.length() > 32) {
    server.send(400, "text/html",
      "<html><body style='font-family:sans-serif'><p>Nama WiFi wajib diisi (maksimal 32 karakter).</p>"
      "<a href='/'>Kembali</a></body></html>");
    return;
  }

  if (pass.length() > 0 && pass.length() < 8) {
    server.send(400, "text/html",
      "<html><body style='font-family:sans-serif'><p>Password WPA minimal 8 karakter. "
      "Kosongkan jika jaringan tanpa password.</p><a href='/'>Kembali</a></body></html>");
    return;
  }

  saveWifiCreds(ssid.c_str(), pass.c_str());

  server.send(200, "text/html",
    "<html><body style='font-family:sans-serif'><h3>Tersimpan</h3>"
    "<p>Perangkat sedang menyambung ke WiFi. Jika berhasil, mode setup akan mati dan IP muncul di LCD.</p>"
    "<p>Jika gagal, sambungkan lagi HP ke SmartPlant-Setup lalu buka 192.168.4.1.</p>"
    "</body></html>");

  // Sambungan dimulai di loop() setelah respons terkirim
  saveRequested = true;
}

void handleScan() {
  scanNetworksNow();
  server.sendHeader("Location", "/", true);
  server.send(302, "text/plain", "");
}

void handleNotFound() {
  // Mengarahkan semua permintaan ke halaman setup (captive portal)
  server.sendHeader("Location", String("http://") + WiFi.softAPIP().toString() + "/", true);
  server.send(302, "text/plain", "");
}

// ==================================================
// SETUP WIFI: START / STOP PORTAL
// ==================================================

void startPortal() {
  if (portalActive) {
    return;
  }

  portalActive = true;
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAP(AP_SSID, AP_PASS);

  dnsServer.start(53, "*", WiFi.softAPIP());

  scanNetworksNow();

  Serial.print("Setup WiFi aktif. Hubungkan HP ke ");
  Serial.print(AP_SSID);
  Serial.println(", lalu buka 192.168.4.1");
}

void stopPortal() {
  if (!portalActive) {
    return;
  }

  portalActive = false;
  dnsServer.stop();
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);

  Serial.println("Setup WiFi ditutup");
}

// ==================================================
// WIFI CONNECTION (NON-BLOCKING)
// ==================================================

void startWifiConnect() {
  if (wifiSsid[0] == '\0') {
    return;
  }

  if (!portalActive) {
    WiFi.mode(WIFI_STA);
  }

  WiFi.begin(wifiSsid, wifiPass);

  wifiAttemptPending = true;
  wifiAttemptStart = millis();
  lastWifiRetry = millis();

  Serial.print("Menyambung ke WiFi: ");
  Serial.println(wifiSsid);
}

// Dipanggil setiap loop. Tidak pernah menahan program: sensor dan
// pompa tetap jalan walaupun WiFi belum tersambung.
void manageWifi() {

  unsigned long now = millis();

  if (WiFi.status() == WL_CONNECTED) {
    if (!wifiWasConnected) {
      wifiWasConnected = true;
      wifiAttemptPending = false;

      Serial.print("WiFi terhubung, IP: ");
      Serial.println(WiFi.localIP());

      stopPortal();
    }
    return;
  }

  wifiWasConnected = false;

  if (wifiAttemptPending) {
    if (now - wifiAttemptStart >= WIFI_CONNECT_TIMEOUT_MS) {
      wifiAttemptPending = false;
      lastWifiRetry = now;

      Serial.println("WiFi gagal tersambung. Program tetap jalan offline.");
      startPortal();
    }
    return;
  }

  // Sambung ulang berkala saat offline
  if (now - lastWifiRetry >= WIFI_RETRY_INTERVAL_MS) {
    lastWifiRetry = now;
    startWifiConnect();
  }
}

// Tahan tombol FLASH 3 detik untuk membuka Setup WiFi kapan saja
void checkPortalButton() {

  bool pressed = digitalRead(PORTAL_BUTTON_PIN) == LOW;

  if (pressed) {
    if (buttonPressStart == 0) {
      buttonPressStart = millis();
    }

    if (!buttonLatched && millis() - buttonPressStart >= PORTAL_HOLD_MS) {
      buttonLatched = true;
      Serial.println("Tombol ditahan: membuka Setup WiFi");
      startPortal();
    }
  } else {
    buttonPressStart = 0;
    buttonLatched = false;
  }
}

// ==================================================
// SETUP
// ==================================================

void setup() {

  Serial.begin(115200);

  // Relay OFF sebelum inisialisasi sensor
  pinMode(RELAY_PIN, OUTPUT);
  digitalWrite(RELAY_PIN, RELAY_ACTIVE_LOW ? HIGH : LOW);

  pinMode(PORTAL_BUTTON_PIN, INPUT_PULLUP);

  // Kredensial WiFi dari EEPROM
  EEPROM.begin(sizeof(WifiCreds));
  loadWifiCreds();

  WiFi.persistent(false);
  WiFi.setAutoReconnect(true);

  // LCD I2C
  Wire.begin(LCD_SDA, LCD_SCL);

  lcd.init();
  lcd.backlight();
  lcd.clear();

  lcd.setCursor(0, 0);
  lcd.print("Smart Plant");

  lcd.setCursor(0, 1);
  lcd.print("Initializing...");

  // DHT
  dht.begin();

  // Rute halaman setup WiFi (aktif saat portal berjalan)
  server.on("/", HTTP_GET, handleRoot);
  server.on("/save", HTTP_POST, handleSave);
  server.on("/scan", HTTP_GET, handleScan);
  server.onNotFound(handleNotFound);
  server.begin();

  delay(1500);

  if (wifiSsid[0] == '\0') {
    // Belum ada WiFi sama sekali: langsung masuk Setup WiFi
    startPortal();
  } else {
    startWifiConnect();
  }

  Serial.println("Smart Plant System Ready!");

  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("System Ready");

  delay(1000);
  lcd.clear();
}

// ==================================================
// MAIN LOOP
// ==================================================

void loop() {

  unsigned long currentMillis = millis();

  checkPortalButton();
  manageWifi();

  // Layani halaman setup selama portal aktif
  if (portalActive) {
    dnsServer.processNextRequest();
    server.handleClient();

    if (saveRequested) {
      saveRequested = false;
      delay(500); // beri waktu respons terkirim sebelum radio pindah channel
      startWifiConnect();
    }
  }

  // Read sensors (tetap jalan walaupun WiFi tidak ada)
  if (currentMillis - lastSensorRead >= SENSOR_INTERVAL) {

    lastSensorRead = currentMillis;

    readSensors();

    displayOnLCD();

    managePump();
  }

  // Send data to server (hanya saat WiFi tersambung)
  if (WiFi.status() == WL_CONNECTED &&
      currentMillis - lastServerSend >= SERVER_INTERVAL) {

    lastServerSend = currentMillis;

    sendSensorData();
  }

  // Check server commands
  checkControlCommands();

  yield();
}