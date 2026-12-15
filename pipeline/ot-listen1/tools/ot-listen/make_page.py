"""LISTEN-1 step 3: write listen.html from the wav labels. Usage: make_page.py OUTROOT  (labels come from wavs/, nothing else)"""
import os, sys, re, html
O = sys.argv[1]
labs = sorted(f[:-4] for f in os.listdir(f'{O}/wavs') if f.endswith('.wav'))
A = sorted([l for l in labs if re.fullmatch(r'A\d+', l)], key=lambda l: int(l[1:]))
B = sorted([l for l in labs if re.fullmatch(r'B\d+', l)])
TAGS = [('hum', 'hum'), ('clatter', 'clatter'), ('machine', 'suction / machine'), ('overlap', 'overlapping talk'), ('muffled', 'distant / muffled'), ('clean', 'clean')]
PRES = [('surgeon', 'surgeon'), ('anaesthetist', 'anaesthetist'), ('nursetech', 'nurse / tech'), ('other', 'other'), ('cannot', 'cannot tell')]
def sel(name): return f'<select name="{name}"><option value="">-</option>' + ''.join(f'<option>{i}</option>' for i in range(7)) + '</select>'
def clipA(l):
    r = ''.join(f'<label><input type="radio" name="q_{l}" value="{i}"> {i}</label>' for i in range(1, 6))
    t = ''.join(f'<label><input type="checkbox" name="t_{l}" value="{k}"> {v}</label>' for k, v in TAGS)
    return (f'<section class="clip" data-label="{l}"><h2>Clip {l}</h2><audio controls preload="none" src="wavs/{l}.wav"></audio>'
            f'<div class="row"><b>Quality</b> {r}</div><div class="row"><b>Noise</b> {t}</div>'
            f'<textarea name="n_{l}" rows="2" placeholder="Notes (optional)"></textarea></section>')
def clipB(i, l):
    p = ''.join(f'<label><input type="checkbox" name="p_{l}" value="{k}"> {v}</label>' for k, v in PRES)
    st = ' <span class="starter">starter</span>' if i < 10 else ''
    return (f'<section class="clip" data-label="{l}"><h2>Segment {l}{st}</h2><audio controls preload="none" src="wavs/{l}.wav"></audio>'
            f'<div class="row"><b>Speakers</b> min {sel("smin_"+l)} max {sel("smax_"+l)}</div><div class="row"><b>Present</b> {p}</div>'
            f'<textarea name="n_{l}" rows="2" placeholder="Notes (optional)"></textarea></section>')
page = f'''<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Listening set</title>
<style>body{{font-family:system-ui,sans-serif;max-width:46rem;margin:1.5rem auto;padding:0 1rem;line-height:1.4}}
.clip{{border:1px solid #bbb;border-radius:8px;padding:.8rem 1rem;margin:1rem 0}}.clip h2{{margin:.1rem 0 .5rem;font-size:1.1rem}}
audio{{width:100%}}.row{{margin:.4rem 0}}.row label{{margin-right:1rem;white-space:nowrap}}textarea{{width:100%;box-sizing:border-box;margin-top:.5rem}}
button{{font-size:1rem;padding:.5rem 1.2rem;margin-right:.5rem}}nav button.on{{background:#222;color:#fff}}.starter{{font-size:.75rem;background:#fe8;border-radius:4px;padding:0 .4rem}}
.part{{display:none}}.part.on{{display:block}}</style></head><body>
<h1>Listening set</h1>
<nav><button type="button" data-p="pa" class="on">Part A: quality ({len(A)})</button><button type="button" data-p="pb">Part B: one case ({len(B)})</button></nav>
<div id="pa" class="part on"><p>{len(A)} clips of 30 seconds. Rate how intelligible the speech is, from <b>1</b> (cannot make out anything) to <b>5</b> (every word is clear). A clip with no speech at all is a 1. Tick every noise that you hear, and add a note if you like. Then press Export.</p>
{''.join(clipA(l) for l in A)}
<p><button class="exp" data-p="pa" type="button">Export Part A TSV</button><span class="msg"></span></p></div>
<div id="pb" class="part"><p>{len(B)} consecutive segments of one recording, in time order. For each, give the fewest and the most people you can hear speaking (0 to 6), and tick who is present. The first ten are marked starter; do those first. Then press Export.</p>
{''.join(clipB(i, l) for i, l in enumerate(B))}
<p><button class="exp" data-p="pb" type="button">Export Part B TSV</button><span class="msg"></span></p></div>
<script>
document.querySelectorAll("nav button").forEach(function(b){{b.addEventListener("click",function(){{
  document.querySelectorAll(".part").forEach(function(p){{p.classList.toggle("on",p.id===b.dataset.p)}});
  document.querySelectorAll("nav button").forEach(function(x){{x.classList.toggle("on",x===b)}});}})}});
function vals(c,n){{return Array.prototype.map.call(c.querySelectorAll('input[name^="'+n+'"]:checked'),function(i){{return i.value}}).join(",")}}
function note(c){{return c.querySelector("textarea").value.replace(/[\\t\\r\\n]+/g," ")}}
document.querySelectorAll(".exp").forEach(function(btn){{btn.addEventListener("click",function(){{
  var A=btn.dataset.p==="pa",rows=[A?"label\\tquality\\ttags\\tnote":"label\\tv_count_min\\tv_count_max\\tv_presence\\troles\\tcannot_tell\\tnote"],missing=0;
  document.querySelectorAll("#"+btn.dataset.p+" .clip").forEach(function(c){{var l=c.dataset.label;
    if(A){{var q=vals(c,"q_");if(!q)missing++;rows.push([l,q,vals(c,"t_"),note(c)].join("\\t"));}}
    else{{var a=c.querySelector('select[name^="smin_"]').value,z=c.querySelector('select[name^="smax_"]').value;if(a===""||z==="")missing++;var ro=vals(c,"p_").split(",").filter(function(v){{return v&&v!=="cannot"}}),vp=ro.length||(z!==""&&+z>0)?"y":(z!==""&&+z===0?"n":"");var ct=vals(c,"p_").split(",").indexOf("cannot")>=0?"y":"n";rows.push([l,a,z,vp,ro.join(";"),ct,note(c)].join("\\t"));}}}});
  var b=new Blob([rows.join("\\n")+"\\n"],{{type:"text/tab-separated-values;charset=utf-8"}});
  var a=document.createElement("a");a.href=URL.createObjectURL(b);a.download=A?"listen1-partA.tsv":"listen1-partB.tsv";document.body.appendChild(a);a.click();a.remove();
  btn.parentNode.querySelector(".msg").textContent=missing?missing+" item(s) not rated yet (exported blank).":"Exported.";}})}});
</script></body></html>
'''
open(f'{O}/listen.html', 'w').write(page); os.chmod(f'{O}/listen.html', 0o600)
print(len(A), len(B))
