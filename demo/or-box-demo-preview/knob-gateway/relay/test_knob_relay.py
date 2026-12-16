"""Relay tests (stdlib unittest). Run: python3 relay/test_knob_relay.py   (Linux: uses the 127.0.0.0/8 aliases as different source addresses)"""
import os, socket, subprocess, sys, threading, time, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
RELAY = os.path.join(HERE, "knob-relay.py")

class Echo:
    def __init__(self):
        self.s = socket.socket(); self.s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.s.bind(("127.0.0.1", 0)); self.s.listen(32); self.port = self.s.getsockname()[1]
        threading.Thread(target=self.run, daemon=True).start()
    def run(self):
        while True:
            try: c, _ = self.s.accept()
            except OSError: return
            threading.Thread(target=self.echo, args=(c,), daemon=True).start()
    def echo(self, c):
        try:
            while True:
                d = c.recv(4096)
                if not d: break
                c.sendall(d)
        except OSError: pass
        c.close()

def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p

def conn(src, port, timeout=3):
    s = socket.socket(); s.settimeout(timeout); s.bind((src, 0)); s.connect(("127.0.0.1", port)); return s

def closed_by_peer(s, wait=1.0):
    s.settimeout(wait)
    try: return s.recv(1) == b""
    except socket.timeout: return False
    except OSError: return True

def works(src, port):
    """True when a connection from src is relayed (echo round trip)."""
    try:
        s = conn(src, port); s.sendall(b"ping"); s.settimeout(3); ok = s.recv(4) == b"ping"; s.close(); return ok
    except OSError: return False

class RelayTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.echo = Echo(); cls.port = free_port()
        cls.p = subprocess.Popen([sys.executable, "-I", RELAY, "--listen", "127.0.0.1", "--port", str(cls.port), "--upstream", f"127.0.0.1:{cls.echo.port}",
                                  "--allow", "127.0.0.0/8", "--max", "8", "--max-per-ip", "2", "--first-byte", "5", "--idle", "120"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        for _ in range(50):
            try: conn("127.0.0.1", cls.port).close(); break
            except OSError: time.sleep(0.1)
    @classmethod
    def tearDownClass(cls):
        cls.p.terminate(); cls.p.wait(5)

    def test_1_relays_bytes(self):
        self.assertTrue(works("127.0.0.1", self.port))

    def test_2_per_source_cap_is_two(self):
        a = [conn("127.0.0.2", self.port) for _ in range(2)]
        third = conn("127.0.0.2", self.port)
        self.assertTrue(closed_by_peer(third), "the third connection from one source must be closed")
        self.assertTrue(works("127.0.0.3", self.port), "another source is not affected")
        for s in a: s.close()

    def test_3_eight_idle_sockets_cannot_block_the_knob(self):
        """The reviewer's repro: 8 idle sockets (4 sources x 2, the per-source cap) fill the total cap of 8. The knob is refused while they are held,
        and gets in once the first-byte deadline (5 s) has closed them."""
        time.sleep(0.5)
        idle = [conn(f"127.0.1.{i}", self.port) for i in range(1, 5) for _ in range(2)]
        time.sleep(0.3)
        self.assertFalse(works("127.0.0.9", self.port), "all 8 slots are held, the knob waits")
        t0 = time.time()
        deadline = t0 + 8
        ok = False
        while time.time() < deadline:
            if works("127.0.0.9", self.port): ok = True; break
            time.sleep(0.5)
        self.assertTrue(ok, "the knob must get in after the idle sockets are closed")
        self.assertLess(time.time() - t0, 7, "within about the 5 s first-byte deadline")
        for s in idle: self.assertTrue(closed_by_peer(s, 0.5))

    def test_4_idle_after_first_bytes_is_not_cut_early(self):
        s = conn("127.0.0.5", self.port); s.sendall(b"a"); s.settimeout(3); self.assertEqual(s.recv(1), b"a")
        time.sleep(6)   # longer than the first-byte deadline, much shorter than the 120 s idle limit
        s.sendall(b"b"); self.assertEqual(s.recv(1), b"b"); s.close()

class DisallowedAndBindTest(unittest.TestCase):
    def test_refused_sources_log_one_summary_not_per_connection(self):
        echo = Echo(); port = free_port()
        p = subprocess.Popen([sys.executable, "-I", RELAY, "--listen", "127.0.0.1", "--port", str(port), "--upstream", f"127.0.0.1:{echo.port}", "--allow", "10.99.0.0/16"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        time.sleep(0.8)
        for _ in range(30): conn("127.0.0.1", port).close()
        time.sleep(0.3); p.terminate(); out = p.communicate(timeout=5)[0]
        self.assertNotIn("refused 127.0.0.1", out); self.assertNotIn("source not allowed", out)
        self.assertEqual(out.count("connect 127.0.0.1"), 0)

    def test_missing_listen_address_backs_off_and_does_not_exit(self):
        port = free_port()
        p = subprocess.Popen([sys.executable, "-I", RELAY, "--listen", "192.0.2.77", "--port", str(port), "--upstream", "127.0.0.1:1", "--allow", "127.0.0.0/8", "--backoff", "0.3,0.6,1"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        time.sleep(3)
        self.assertIsNone(p.poll(), "the relay must stay up")
        p.terminate(); out = p.communicate(timeout=5)[0]
        self.assertIn("cannot listen on 192.0.2.77", out)
        self.assertNotIn("Traceback", out)
        self.assertLessEqual(out.count("cannot listen"), 4, "logged once per change, not per attempt forever")

if __name__ == "__main__":
    unittest.main(verbosity=2)
