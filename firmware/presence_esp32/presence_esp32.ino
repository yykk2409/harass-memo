// 会議室の人感センサーの「動いた」を、PCのメモアプリ(harass-memo)へ送る。ESP32用(Arduino IDE)。
//
// 送るのは {"motion": true} だけ。誰が何をしたかは扱わない。
// 記録を始める・終えるかどうかは、PC側の設定(既定は手動のみ)で決まる。ここでは決めない。
//
// 使い方:
//   1. config.example.h を config.h にコピーして、Wi-Fi・宛先・ピンを書き換える
//   2. Arduino IDEで、ボードマネージャから「esp32 by Espressif Systems」を入れ、使うボードを選んで書き込む
//   3. シリアルモニタ(115200)で、接続と送信の結果を見る
//
// 注意(ハード):
//   - ESP32の入力は3.3 Vで、5 Vには耐えない。センサーの電源の電圧・出力の電圧・配線は、
//     使うモジュールとボードのデータシートで確かめること。ここでは、どの値が安全かを推測しない。実機で未確認。
//   - 人感センサーの多くは、電源を入れてからしばらく出力が安定しない。データシートの時間を待つ。

#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>

#include "config.h"
#include "motion_gate.h"

#if PIR_PIN < 0
#error "config.h の PIR_PIN に、実際に配線したGPIO番号を入れてください"
#endif

static MotionGate gate(MIN_GAP_MS);
static const uint32_t POLL_MS = 50;

static void connectWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  Serial.printf("Wi-Fi %s に接続しています", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("接続しました: %s\n", WiFi.localIP().toString().c_str());
  } else {
    Serial.println("接続できませんでした。あとでもう一度試します");
  }
}

static bool sendMotion() {
  connectWifi();
  if (WiFi.status() != WL_CONNECTED) return false;

  String url = ROOM_URL;
  bool https = url.startsWith("https://");
  WiFiClient plain;
  WiFiClientSecure secure;
  HTTPClient http;
  http.setTimeout(5000);
  bool ok;
  if (https) {
    if (strlen(ROOT_CA) > 0) {
      secure.setCACert(ROOT_CA);
    } else {
      secure.setInsecure();  // config.h の ROOT_CA を参照
    }
    ok = http.begin(secure, url);
  } else {
    ok = http.begin(plain, url);
  }
  if (!ok) {
    Serial.println("宛先を開けませんでした。ROOM_URL を確かめてください");
    return false;
  }
  http.addHeader("content-type", "application/json");
  int code = http.POST("{\"motion\":true}");
  http.end();
  if (code >= 200 && code < 300) {
    Serial.println("動きを送りました");
    return true;
  }
  if (code == 404) {
    Serial.println("部屋が見つかりません。記録画面の部屋のコードを確かめてください");
  } else {
    Serial.printf("送れませんでした: %d %s\n", code, HTTPClient::errorToString(code).c_str());
  }
  return false;
}

void setup() {
  Serial.begin(115200);
  delay(200);
  pinMode(PIR_PIN, INPUT);  // プルアップ・プルダウンの要否は、モジュールの出力の形式で決まる。データシートで確かめる
  if (strlen(ROOT_CA) == 0 && String(ROOM_URL).startsWith("https://")) {
    Serial.println("注意: ROOT_CA が空なので、PCの証明書を確かめずに送ります");
  }
  connectWifi();
  Serial.printf("GPIO%d の動きを待っています(同じ合図は%d秒あけて送る)\n", PIR_PIN, MIN_GAP_MS / 1000);
}

void loop() {
  bool level = digitalRead(PIR_PIN) == (PIR_ACTIVE_HIGH ? HIGH : LOW);
  if (gate.update(level, millis())) sendMotion();
  delay(POLL_MS);
}
