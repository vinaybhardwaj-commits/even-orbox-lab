import { load } from "./tsload.mjs";
const { calm, nameCase } = await load("/home/eta/wt/demo-v2p1/src/lib/case-history/calm.ts");
const C = [["T.T. GIVEN, B.P. STABLE","T.T. Given, B.P. Stable"],["INJ CEFTRIAXONE 1GM I.V. GIVEN","Inj ceftriaxone 1 gm I.V. Given"],["PATIENT SHIFTED TO I.C.U. ON VENTILATOR","Patient shifted to I.C.U. On ventilator"],["DR A.G. RAO OPERATED TODAY","Dr A.G. Rao operated today"],["TUMOUR WHO GRADE II, STAGE IV","Tumour WHO grade II, stage IV"],["BILATERAL MMA,LEFT ETHMOIDECTOMY DONE","Bilateral MMA,left ethmoidectomy done"],["PRBC-2 UNITS GIVEN IN OT","PRBC-2 units given in OT"],["ASA II/III, MALLAMPATI III","ASA II/III, mallampati III"],["WHO GAVE THE ORDER TODAY","Who gave the order today"]];
const N = [["DR. JOHN MCDONALD","Dr. John McDonald"],["DR MACEDO","Dr. Macedo"],["DR MACHADO","Dr. Machado"],["DR MACLEOD","Dr. MacLeod"],["DR MACDONALD","Dr. MacDonald"],["DR MACKENZIE","Dr. MacKenzie"],["DR MACINTYRE","Dr. MacIntyre"],["DR AISHA AL-HASSAN","Dr. Aisha Al-Hassan"],["DR. SEAN O'BRIEN","Dr. Sean O'Brien"]];
let bad=0;
for (const [i,w] of C){const g=calm(i);const ok=g===w;if(!ok)bad++;console.log(ok?"PASS":"FAIL",JSON.stringify(i),"->",JSON.stringify(g),ok?"":"want "+JSON.stringify(w));}
for (const [i,w] of N){const g=nameCase(i);const ok=g===w;if(!ok)bad++;console.log(ok?"PASS":"FAIL",JSON.stringify(i),"->",JSON.stringify(g),ok?"":"want "+JSON.stringify(w));}
console.log(bad?bad+" FAILED":"ALL PASS");
