import cadquery as cq, sys
from cadquery import importers
d="/home/vinay/crowpanel/elecrow146/3D file/"
def load(f): return importers.importStep(d+f).solids().vals()
A=load("1.46_Rotary_Display_asm_1_asm.stp"); B=load("CrowPanel 1.46inch-HMI ESP32 Rotary Display(Base Plate).stp")
def holes(s,name):
    print("##",name,"vol %.0f"%s.Volume())
    seen=set()
    for f in s.Faces():
        if f.geomType()=="CYLINDER":
            c=f.Center(); bb=f.BoundingBox()
            r=(max(bb.xlen,bb.ylen,bb.zlen)) # rough
            key=(round(c.x,1),round(c.y,1),round(c.z,1))
            # radius via first wire edge
            try:
                e=[e for e in f.Edges() if e.geomType()=="CIRCLE"][0]; rad=e.radius()
            except: rad=-1
            if key in seen: continue
            seen.add(key)
            print("cyl rad %.2f ctr(%.1f,%.1f,%.1f) bb %.1f %.1f %.1f"%(rad,c.x,c.y,c.z,bb.xlen,bb.ylen,bb.zlen))
for i in (75,40,39): holes(A[i],"A%d"%i)
holes(B[93],"B93")
