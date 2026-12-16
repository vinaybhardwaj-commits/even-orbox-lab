import cadquery as cq, sys
from cadquery import importers
d="/home/vinay/crowpanel/elecrow146/3D file/"
for f in ["CrowPanel 1.46inch-HMI ESP32 Rotary Display(Base Plate).stp","1.46_Rotary_Display_asm_1_asm.stp"]:
    w=importers.importStep(d+f)
    bb=w.val().BoundingBox()
    print("==",f)
    print("bbox x %.2f..%.2f y %.2f..%.2f z %.2f..%.2f  size %.2f %.2f %.2f"%(bb.xmin,bb.xmax,bb.ymin,bb.ymax,bb.zmin,bb.zmax,bb.xlen,bb.ylen,bb.zlen))
    sol=w.solids().vals()
    print("solids",len(sol))
    for i,s in enumerate(sol):
        b=s.BoundingBox()
        print(i,"vol %.1f"%s.Volume(),"c(%.1f,%.1f,%.1f)"%(b.center.x,b.center.y,b.center.z),"size %.1f %.1f %.1f"%(b.xlen,b.ylen,b.zlen),"z %.1f..%.1f"%(b.zmin,b.zmax))
