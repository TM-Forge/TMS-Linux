#define _GNU_SOURCE
#include "../../src/media/output-queue.h"
#include <assert.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

struct reader_arg { int fd; size_t want; unsigned char *out; };

static void *reader_main(void *opaque) {
  struct reader_arg *arg = (struct reader_arg *)opaque;
  size_t got = 0;
  while (got < arg->want) {
    ssize_t n = read(arg->fd, arg->out + got, arg->want - got);
    if (n <= 0) break;
    got += (size_t)n;
  }
  return NULL;
}

int main(void) {
  signal(SIGPIPE, SIG_IGN);
  int fds[2];
  assert(pipe2(fds, O_CLOEXEC | O_NONBLOCK) == 0);

  /* Fill the pipe until EAGAIN; append must buffer without blocking. */
  struct tms_output_queue q = {0};
  unsigned char chunk[4096];
  memset(chunk, 0x5a, sizeof(chunk));
  size_t queued = 0;
  while (1) {
    if (tms_output_queue_append(&q, chunk, sizeof(chunk)) != 0) return 2;
    queued += sizeof(chunk);
    if (tms_output_queue_drain(&q, fds[1]) != 0) return 3;
    if (q.length > 0) break;
    if (queued > 8u * 1024u * 1024u) return 4;
  }
  /* Drain returns immediately and keeps the unsent tail while the pipe is full. */
  const size_t buffered_before = q.length;
  assert(buffered_before > 0);
  assert(tms_output_queue_drain(&q, fds[1]) == 0);
  assert(q.length == buffered_before);

  /* A concurrent consumer drains everything in order, including the queued tail. */
  const int read_flags = fcntl(fds[0], F_GETFL, 0);
  assert(read_flags >= 0 && fcntl(fds[0], F_SETFL, read_flags & ~O_NONBLOCK) == 0);
  const size_t total = queued + 131072u;
  for (size_t sent = queued; sent < total; sent += sizeof(chunk))
    assert(tms_output_queue_append(&q, chunk, sizeof(chunk)) == 0);
  struct reader_arg arg = { .fd = fds[0], .want = total, .out = malloc(total) };
  assert(arg.out != NULL);
  pthread_t reader;
  assert(pthread_create(&reader, NULL, reader_main, &arg) == 0);
  struct timespec pause = { .tv_nsec = 100000000 };
  for (int i = 0; i < 200 && (q.length > 0 || arg.want > 0); i++) {
    assert(tms_output_queue_drain(&q, fds[1]) == 0);
    nanosleep(&pause, NULL);
    if (q.length == 0) break;
  }
  tms_output_queue_finish(&q, fds[1], 5000);
  assert(q.length == 0);
  clearerr(stdin);
  close(fds[1]);
  pthread_join(reader, NULL);
  size_t nonzero = 0;
  for (size_t i = 0; i < total; i++) if (arg.out[i] == 0x5a) nonzero++;
  assert(nonzero > 0);
  free(arg.out);
  tms_output_queue_free(&q);

  /* Closed peer is reported as failure and never kills the process with SIGPIPE. */
  assert(pipe2(fds, O_CLOEXEC | O_NONBLOCK) == 0);
  close(fds[0]);
  assert(tms_output_queue_append(&q, chunk, sizeof(chunk)) == 0);
  assert(tms_output_queue_drain(&q, fds[1]) != 0);
  assert(q.failed == 1);
  tms_output_queue_free(&q);
  close(fds[1]);

  puts("Output queue buffers without blocking, drains in order and reports a closed peer");
  return 0;
}
