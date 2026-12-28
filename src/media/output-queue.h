#ifndef TMS_OUTPUT_QUEUE_H
#define TMS_OUTPUT_QUEUE_H

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

/* Non-blocking encoded-output queue used by the DRM/KMS media engine.
 * RTMP publisher backpressure must never stop KMS capture or the GPU preview,
 * so encoded Matroska bytes are buffered here and drained opportunistically. */
struct tms_output_queue {
  uint8_t *data;
  size_t offset, length, capacity;
  int failed;
};

static inline int tms_output_queue_append(struct tms_output_queue *q,
                                          const uint8_t *data, size_t size) {
  if (!q || (!data && size)) return -1;
  if (size == 0) return 0;
  if (q->offset > 0 && q->offset + q->length + size > q->capacity) {
    if (q->length) memmove(q->data, q->data + q->offset, q->length);
    q->offset = 0;
  }
  if (q->offset + q->length + size > q->capacity) {
    size_t capacity = q->capacity ? q->capacity : 65536u;
    while (capacity < q->offset + q->length + size) capacity *= 2u;
    uint8_t *next = (uint8_t *)realloc(q->data, capacity);
    if (!next) return -1;
    q->data = next;
    q->capacity = capacity;
  }
  memcpy(q->data + q->offset + q->length, data, size);
  q->length += size;
  return 0;
}

/* Try to write queued bytes without ever blocking. Returns -1 if the peer
 * closed the pipe. */
static inline int tms_output_queue_drain(struct tms_output_queue *q, int fd) {
  if (!q || q->failed) return -1;
  while (q->length > 0) {
    ssize_t written = write(fd, q->data + q->offset, q->length);
    if (written > 0) {
      q->offset += (size_t)written;
      q->length -= (size_t)written;
      if (q->length == 0) q->offset = 0;
      continue;
    }
    if (written < 0 && errno == EINTR) continue;
    if (written < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return 0;
    q->failed = 1;
    return -1;
  }
  return 0;
}

/* Drain during graceful stream shutdown with a bounded wait so a dead
 * publisher can never hold the capture process open forever. */
static inline void tms_output_queue_finish(struct tms_output_queue *q, int fd,
                                           int timeout_ms) {
  if (!q || q->failed) return;
  struct timespec start;
  if (clock_gettime(CLOCK_MONOTONIC, &start) != 0) return;
  const int64_t deadline_ns = (int64_t)start.tv_sec * 1000000000LL +
                              start.tv_nsec + (int64_t)timeout_ms * 1000000LL;
  while (q->length > 0) {
    if (tms_output_queue_drain(q, fd) != 0) return;
    if (q->length == 0) return;
    struct timespec now;
    if (clock_gettime(CLOCK_MONOTONIC, &now) != 0) return;
    const int64_t remaining_ns = deadline_ns -
        ((int64_t)now.tv_sec * 1000000000LL + now.tv_nsec);
    if (remaining_ns <= 0) return;
    const int wait_ms = (int)((remaining_ns + 999999LL) / 1000000LL);
    struct pollfd pfd = { .fd = fd, .events = POLLOUT };
    const int ready = poll(&pfd, 1, wait_ms);
    if (ready < 0 && errno == EINTR) continue;
    if (ready <= 0) return;
    if (pfd.revents & (POLLERR | POLLHUP | POLLNVAL)) {
      if (tms_output_queue_drain(q, fd) != 0) return;
      q->failed = 1;
      return;
    }
  }
}

static inline void tms_output_queue_free(struct tms_output_queue *q) {
  if (!q) return;
  free(q->data);
  memset(q, 0, sizeof(*q));
}

#endif
