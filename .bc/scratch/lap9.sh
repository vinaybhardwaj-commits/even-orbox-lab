S=lap$RANDOM; C=sim-lap-chole; U=localhost:43144/api/note-agent
post(){ curl -s -o /tmp/lap9.out -w "%{http_code}" -X POST $U -H 'content-type: application/json' -d "$1"; echo " $(python3 -c "import json;d=json.load(open('/tmp/lap9.out'));print(d.get('error'),'|say:',d.get('say'),'|pending:',d.get('state',{}).get('pendingQuestionSlot'))")"; }
echo "-- open"; post "{\"surgeon\":true,\"mode\":\"type\",\"sessionId\":\"$S\",\"caseId\":\"$C\",\"action\":\"open\"}"
echo "-- dismiss"; post "{\"surgeon\":true,\"mode\":\"type\",\"sessionId\":\"$S\",\"caseId\":\"$C\",\"action\":\"dismiss\"}"
echo "-- no drain"; post "{\"surgeon\":true,\"mode\":\"type\",\"sessionId\":\"$S\",\"caseId\":\"$C\",\"action\":\"commit\",\"text\":\"no drain\"}"
echo "-- dismiss"; post "{\"surgeon\":true,\"mode\":\"type\",\"sessionId\":\"$S\",\"caseId\":\"$C\",\"action\":\"dismiss\"}"
echo "-- cvs"; post "{\"surgeon\":true,\"mode\":\"type\",\"sessionId\":\"$S\",\"caseId\":\"$C\",\"action\":\"commit\",\"text\":\"Critical view of safety achieved, cystic duct and artery clipped\"}"
curl -s "$U?sessionId=$S&caseId=$C&surgeon=1" | python3 -c "
import json,sys
w=json.load(sys.stdin)['working']
for s in w['sections']:
    r=[(l['text'][:70],l.get('origin','-')) for l in s['lines'] if not l.get('notRecorded')]
    if r and s['key'] in ('findings','steps','drains','procedure'): print(s['key'],r)
print('notPlaced',[n['text'][:50] for n in w['notPlaced']])"
