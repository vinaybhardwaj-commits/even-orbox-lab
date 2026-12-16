import sys, time, runpy
src = open('knob-serial.py').read().replace('\nmain()', '\n#main()')
g = {'__name__': 'ks'}
exec(compile(src, 'ks', 'exec'), g)
ser = g['open_port']()
dur = float(sys.argv[1]); cmds = sys.argv[2:]
t0 = time.time(); buf = b''
sent = False
while time.time() - t0 < dur:
    if cmds and not sent and time.time() - t0 > 25:
        for c in cmds:
            g['send'](ser, c); time.sleep(1.5)
        sent = True
    d = ser.read(512)
    if not d: continue
    buf += d
    while b'\n' in buf:
        l, buf = buf.split(b'\n', 1)
        print('%6.1f %s' % (time.time() - t0, l.decode('utf8', 'replace').rstrip()), flush=True)
