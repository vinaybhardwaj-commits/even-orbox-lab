import sys, time
src = open('knob-serial.py').read().replace('\nmain()', '\n#main()')
g = {'__name__': 'ks'}; exec(compile(src, 'ks', 'exec'), g)
ser = g['open_port']()
ser.dtr = False; ser.rts = True; time.sleep(0.2); ser.rts = False; time.sleep(0.1)
t0 = time.time()
while time.time() - t0 < float(sys.argv[1]):
    d = ser.read(1024)
    if d: sys.stdout.write(d.decode('utf8', 'replace')); sys.stdout.flush()
