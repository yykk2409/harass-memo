# presence_esp32 — 会議室の人感センサー(ESP32)

人感センサーの「動いた」を、メモアプリ(`memo-next/`)の部屋へ `{"motion": true}` として送る。
誰が何をしたかは扱わない。記録を始める・終えるかどうかは、記録画面の設定(既定は手動のみ)で決まる。

## 書き込み

1. Arduino IDE のボードマネージャで「esp32 by Espressif Systems」を入れ、使うボードを選ぶ。
2. `config.example.h` を `config.h` にコピーし、Wi-Fi(2.4 GHz)、宛先 `ROOM_URL`、`PIR_PIN` を書き換える。
   `config.h` は `.gitignore` 済み(Wi-Fiのパスワードを入れるため)。`PIR_PIN` が `-1` のままだとコンパイルが止まる。
3. 書き込んで、シリアルモニタ(115200)で「接続しました」「動きを送りました」を確かめる。

PC側は、ESP32から届くように `cd memo-next && npm run dev:lan` で起動する(https)。
`ROOT_CA` に `cat "$(mkcert -CAROOT)/rootCA.pem"` の中身を貼ると、PCの証明書を確かめて送る。空なら確かめずに送る。

## 配線

**このリポジトリでは配線・電圧を決めない。** ESP32の入力は3.3 Vで、5 Vには耐えない。センサーの電源電圧、出力の電圧と形式
(プルアップの要否など)、使えるピンは、使うセンサーモジュールとボードのデータシートで確かめること。実機では未確認。

## 試験

- センサー無しで合図だけ送る: `python tools/presence_sim.py --url http://127.0.0.1:3100/api/room/<部屋のコード> --simulate 3`
- 判定(`motion_gate.h`: 動き無し→ありで1回、同じ合図は `MIN_GAP_MS` あける)は `tests/test_presence_esp32.py` がPCのC++で確かめる。
