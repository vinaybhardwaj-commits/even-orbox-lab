// Swift's Glibc module does not export <sys/timex.h>; this is the one read-only call the clock check needs.
#ifndef CTIMEX_H
#define CTIMEX_H
/// adjtimex(2) with modes 0: reads the kernel's NTP state, changes nothing. Returns 0 on success, -1 (errno set) on failure.
/// `status` is timex.status (STA_* bits), `maxerror` is timex.maxerror in microseconds.
int ctimex_read(long *status, long *maxerror);
#endif
