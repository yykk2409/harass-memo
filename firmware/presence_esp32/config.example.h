// このファイルを config.h にコピーして、値を書き換える。config.h は .gitignore 済み
// (Wi-Fiのパスワードを含むので、gitに入れない)。
#pragma once

// 2.4 GHzのWi-Fi(ESP32は5 GHzに繋がらない)。PCと同じネットワークにする
#define WIFI_SSID     "your-ssid"
#define WIFI_PASSWORD "your-password"

// メモアプリの部屋の宛先。記録画面に出る部屋のコードを入れる。
// PCで `npm run dev:lan` を使うときは https になる。
#define ROOM_URL "https://192.168.0.10:3100/api/room/XXXXXX"

// 人感センサーの出力を繋いだGPIO番号。実際の配線とボードのピン配置を見て自分で決める
// (-1 のままだとコンパイルが止まる)。
#define PIR_PIN -1

// センサーの出力が「動きあり」のときの論理。多くのモジュールはHIGHだが、データシートで確かめる
#define PIR_ACTIVE_HIGH 1

// 同じ合図を送る最短の間隔(ミリ秒)
#define MIN_GAP_MS 5000

// https のときの証明書。`npm run dev:lan` の証明書は mkcert で作られるので、
// `cat "$(mkcert -CAROOT)/rootCA.pem"` の中身をここに貼ると、相手のPCを確かめて送る。
// 空のままだと証明書を確かめずに送る(送るのは {"motion": true} だけだが、なりすましの合図は防げない)。
#define ROOT_CA ""
