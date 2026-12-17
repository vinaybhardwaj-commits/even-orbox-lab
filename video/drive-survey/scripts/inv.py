import json,re,collections,sys
W='work/'
d=json.load(open(W+'ls_ot.json'))
light={x['ID'] for x in json.load(open(W+'ls_light.json'))}
VEXT={'mov','mp4','avi','mkv','webm','mts','m4v'}
files=[]
for x in d:
    ext=x['Name'].rsplit('.',1)[-1].lower()
    if ext not in VEXT: continue
    p=x['Path']
    if x['Name'].startswith('._') or x['Size']<1_000_000:
        scope='skipped_tiny_or_appledouble'
    else: scope='surgical_candidate'
    parts=p.split('/')[:-1]
    if parts and parts[-1]=='video_files': parts=parts[:-1]
    part_of='lap' if "Laparoscopy" in p else 'open'
    tape = part_of=='open' and re.match(r'V_\d{8}_\d{6}\.mp4',x['Name']) is not None
    case_folder='/'.join(parts)
    key_src = p if tape else case_folder
    files.append(dict(path=p,name=x['Name'],id=x['ID'],size=x['Size'],modified=x['ModTime'],ext=ext,film=part_of,scope=scope,case_folder=case_folder,_k=key_src,in_light_folder=x['ID'] in light))
cases=collections.OrderedDict()
for f in sorted(files,key=lambda f:(f['_k'],f['name'])):
    cases.setdefault(f['_k'],[]).append(f)
def parse(folder):
    b=folder.rsplit('/',1)[-1]
    m=re.match(r'^(\d{2})(\d{2})(\d{4})_(\d{6})$',b)
    if m and m.group(3)=='2026': return m.group(3)+m.group(1)+m.group(2)+m.group(4),None
    m=re.match(r'^(\d{8})_?(\d{4,6})?(.*)$',b)
    if not m: return None,None
    dt=m.group(1)+(m.group(2) or '')
    n=re.match(r'^_[-#]*(\d{3,7})(?!\d)',m.group(3))
    if n and m.group(2) and len(m.group(2)) in (4,6): return dt,n.group(1)
    return dt,None
def sk(item):
    k,fs=item
    return (fs[0]['film']!='lap', fs[0]['modified'])
out=[];rows=[]
for i,(k,fs) in enumerate(sorted(cases.items(),key=sk),1):
    ck='C%03d'%i
    fs.sort(key=lambda f:f['name'])
    dt,num=parse(fs[0]['case_folder']) if not k.endswith('.mp4') else (None,None)
    if k.endswith('.mp4'):
        m=re.search(r'V_(\d{8})_(\d{6})',k); dt=m.group(1)+m.group(2)
    for j,f in enumerate(fs,1):
        f['case']=ck; f['part_index']=j; f.pop('_k')
    vf=[f for f in fs if f['scope']=='surgical_candidate']
    out.append(dict(case=ck,film=fs[0]['film'],folder=fs[0]['case_folder'],tape=k.endswith('.mp4'),date_time=dt,hospital_number=num,parts=len(vf),total_bytes=sum(f['size'] for f in vf),files=fs))
    if vf and not k.endswith('.mp4'): rows.append((ck,fs[0]['film'],dt or '',num or '',len(vf),sum(f['size'] for f in vf)))
inv=dict(generated='2026-11-16',source='rclone lsjson orboxdrive: --drive-shared-with-me, EHRC - OT Data only',cases=out)
json.dump(inv,open('out/inventory.json','w'),indent=1)
with open('out/cases-for-booking.tsv','w') as o:
    o.write('case_key\tfilm\tdate_time_from_folder\thospital_number_from_folder\tpart_count\ttotal_bytes\n')
    for r in sorted(rows,key=lambda r:r[0]): o.write('\t'.join(map(str,r))+'\n')
al=[f for c in out for f in c['files']]
sv=[f for f in al if f['scope']=='surgical_candidate']
print('cases',len(out),'lap',sum(c['film']=='lap' for c in out),'open',sum(c['film']=='open' for c in out),'tapes',sum(c['tape'] for c in out))
print('video files',len(al),'sampleable',len(sv),'GB',sum(f['size'] for f in sv)/1e9,'tiny',len(al)-len(sv))
print('nonnum',sum(1 for r in rows if not r[3]),'nodt',sum(1 for r in rows if not r[2]),'rows',len(rows))
print('light overlap',sum(f['in_light_folder'] for f in al))
print('multi',collections.Counter(c['parts'] for c in out))
