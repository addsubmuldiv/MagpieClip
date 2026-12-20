#include <stdbool.h>
// 在主应用已启动时唤醒记录页。冷启动由 quick_entry 从本机读取请求。
void magpie_signal_quick(void);
void magpie_schedule_wake(bool expired);
