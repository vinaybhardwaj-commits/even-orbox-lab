#include "ctimex.h"
#include <string.h>
#include <sys/timex.h>

int ctimex_read(long *status, long *maxerror) {
    struct timex t;
    memset(&t, 0, sizeof t);
    t.modes = 0; /* read-only: no field is applied */
    if (adjtimex(&t) == -1) return -1;
    *status = (long)t.status;
    *maxerror = (long)t.maxerror;
    return 0;
}
