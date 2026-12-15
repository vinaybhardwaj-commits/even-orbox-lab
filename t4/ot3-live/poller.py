"""Read-only pollers. One persistent ssh ControlMaster per host, ConnectTimeout 8, one command per host at a time (skip the tick if busy)."""
import subprocess, threading, time, datetime

SSH = ["ssh", "-o", "ControlMaster=auto", "-o", "ControlPath=/tmp/ot3live-ssh/%C", "-o", "ControlPersist=600",
       "-o", "ConnectTimeout=8", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=2"]
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))


class HostPoller:
    def __init__(self, host, runner=None):
        self.host, self.busy, self.lock = host, False, threading.Lock()
        self.runner = runner or self._ssh

    def _ssh(self, cmd, timeout=12):
        r = subprocess.run(SSH + [self.host, cmd], capture_output=True, timeout=timeout)
        if r.returncode != 0:
            raise RuntimeError(f"ssh {self.host} rc={r.returncode}")
        return r.stdout

    def run(self, cmd):
        """Returns bytes, or None when the previous command on this host is still running (skip the tick). Errors raise."""
        if not self.lock.acquire(blocking=False):
            return None
        try:
            return self.runner(cmd)
        finally:
            self.lock.release()


def monitor_cmd(nbytes, now=None, back=0):
    t = (now or datetime.datetime.now(IST)) - datetime.timedelta(hours=back)
    return f"sudo -n tail -c {int(nbytes)} /var/lib/private/ot-vitals-hl7/{t:%Y-%m-%d}/raw-{t:%H}.log"


def vent_cmd(nbytes=8000):
    return f"tail -c {int(nbytes)} /var/tmp/wato-catch/tcp1550.raw"
