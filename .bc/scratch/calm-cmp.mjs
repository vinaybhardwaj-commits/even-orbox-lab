import { load } from "./tsload.mjs";
const H = await load("/home/eta/wt/demo-v2p1/src/lib/case-history/calm.ts");
const B = await load("/home/eta/wt/demo-v2p1/.bc/scratch/headsrc/calm.ts").catch(()=>null);
const T=["GA WITH ETT, NBM 6 HRS, TXA 1GM","PATIENT'S HB 9.2, INR 1.1","DRAIN 1800ML (RT SIDE)","SHIFTED TO PACU, POD 0","CLASS I WOUND, TYPE II FRACTURE","I GAVE IT AND I CHECKED","VITAMIN K AND VIT C GIVEN","LEFT SIDE, TYPE X COLLAGEN","BILATERAL MMA,LEFT ETHMOIDECTOMY DONE","PRBC-2 UNITS GIVEN IN OT","ASA II/III, MALLAMPATI III"];
for(const t of T){console.log(JSON.stringify(H.calm(t)), B? (B.calm(t)===H.calm(t)?"same":"DIFF "+JSON.stringify(B.calm(t))):"");}
