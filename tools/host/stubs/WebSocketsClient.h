// The rest of what net.h names, for host tests: FreeRTOS queues, Wi-Fi and the WebSocket client. The socket is `sock`: what is handed to it is kept in
// sock.sent, and it can be told to take nothing. The network task itself does not run.
#pragma once
#include <Arduino.h>
#include <string>
#include <vector>

struct FakeSocket {
  std::vector<std::string> sent;   // frames the socket took, oldest first
  bool refuses = false;
};
static inline FakeSocket sock;

typedef void *SemaphoreHandle_t;
typedef void *QueueHandle_t;
typedef void *TaskHandle_t;
#define pdTRUE 1
#define portMAX_DELAY 0xFFFFFFFFu
#define pdMS_TO_TICKS(x) (x)
static inline char hostTxQueue, hostCtlQueue;
static inline SemaphoreHandle_t xSemaphoreCreateMutex() { static char m; return &m; }
static inline int xSemaphoreTake(SemaphoreHandle_t, uint32_t) { return pdTRUE; }
static inline void xSemaphoreGive(SemaphoreHandle_t) {}
static inline QueueHandle_t xQueueCreate(int, size_t size) { return size == sizeof(char *) ? (void *)&hostTxQueue : (void *)&hostCtlQueue; }
/** The send queue holds one pointer to a malloc'd frame (net::WsTx). */
static inline int xQueueSend(QueueHandle_t q, const void *item, uint32_t) {
  if (q != &hostTxQueue) return pdTRUE;
  if (sock.refuses) return 0;
  char *d = *(char *const *)item; sock.sent.push_back(d); free(d); return pdTRUE;
}
static inline int xQueueReceive(QueueHandle_t, void *, uint32_t) { return 0; }
static inline void vTaskDelay(uint32_t) {}
static inline void xTaskCreatePinnedToCore(void (*)(void *), const char *, int, void *, int, TaskHandle_t *h, int) { static char t; *h = &t; }

typedef enum { WStype_ERROR, WStype_DISCONNECTED, WStype_CONNECTED, WStype_TEXT } WStype_t;
struct WebSocketsClient {
  void onEvent(void (*)(WStype_t, uint8_t *, size_t)) {}
  void enableHeartbeat(int, int, int) {}
  void setReconnectInterval(uint32_t) {}
  void beginSslWithCA(const char *, int, const char *, const char *, const char *) {}
  void disconnect() {}
  void loop() {}
  bool isConnected() { return true; }
  void sendTXT(String &) {}
};

#define WIFI_STA 1
#define WIFI_SCAN_RUNNING (-1)
#define WL_CONNECTED 3
#define WIFI_POWER_8_5dBm 34
typedef enum { ARDUINO_EVENT_WIFI_STA_CONNECTED, ARDUINO_EVENT_WIFI_STA_DISCONNECTED, ARDUINO_EVENT_WIFI_STA_GOT_IP, ARDUINO_EVENT_WIFI_STA_AUTHMODE_CHANGE } arduino_event_id_t;
typedef union {
  struct { uint8_t channel; int authmode; } wifi_sta_connected;
  struct { uint8_t bssid[6]; uint8_t reason; int8_t rssi; } wifi_sta_disconnected;
} arduino_event_info_t;
struct FakeWiFi {
  void onEvent(void (*)(arduino_event_id_t, arduino_event_info_t)) {}
  void mode(int) {}
  void disconnect() {}
  void scanDelete() {}
  void scanNetworks(bool) {}
  int scanComplete() { return 0; }
  String SSID(int) { return String(); }
  int RSSI(int = 0) { return 0; }
  int channel(int) { return 1; }
  uint8_t *BSSID(int) { static uint8_t b[6]; return b; }
  int encryptionType(int) { return 0; }
  void setAutoReconnect(bool) {}
  void setTxPower(int) {}
  int getTxPower() { return 0; }
  void begin(const char *, const char *, int, const uint8_t *, bool) {}
  int status() { return 0; }
};
static inline FakeWiFi WiFi;
static inline void configTime(long, int, const char *, const char *) {}
#if defined(__GLIBC__) && (__GLIBC__ < 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ < 38))
static inline size_t strlcpy(char *d, const char *s, size_t n) { size_t l = strlen(s); if (n) { size_t k = l < n - 1 ? l : n - 1; memcpy(d, s, k); d[k] = 0; } return l; }
#endif
