// 人感センサーの出力から「送る合図」を決める部分。ハードに依存しないので、PCでもテストできる
// (tests/test_presence_esp32.py)。誰が何をしたかは扱わず、「動いた」かどうかだけを見る。
#pragma once
#include <stdint.h>

class MotionGate {
 public:
  explicit MotionGate(uint32_t minGapMs) : minGapMs_(minGapMs) {}

  // level: センサーの出力(動きあり=true)。nowMs: 起動からのミリ秒(millis())。
  // 「動き無し→動きあり」に変わり、前回の合図から minGapMs 以上たっていれば true(送る)。
  // 出力が動きありのまま続いても、1回しか送らない。
  bool update(bool level, uint32_t nowMs) {
    bool rising = level && !prev_;
    prev_ = level;
    if (!rising) return false;
    // 符号なしの引き算なので、millis() が約49日で一周しても正しく比べられる
    if (sent_ && (uint32_t)(nowMs - lastMs_) < minGapMs_) return false;
    sent_ = true;
    lastMs_ = nowMs;
    return true;
  }

 private:
  uint32_t minGapMs_;
  bool prev_ = false;
  bool sent_ = false;
  uint32_t lastMs_ = 0;
};
