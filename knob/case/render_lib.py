import numpy as np, trimesh, matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from mpl_toolkits.mplot3d.art3d import Poly3DCollection
def shade(mesh, light=(0.4,0.3,0.85), base=(0.55,0.65,0.8)):
    n=mesh.face_normals; l=np.array(light); l=l/np.linalg.norm(l)
    i=np.clip(n@l,0,1)*0.7+0.3
    return np.clip(np.outer(i,base),0,1)
def draw(meshes, fn, elev=25, azim=-60, up="z", title="", size=7):
    """meshes: list of (trimesh, color base). z-up coordinates."""
    fig=plt.figure(figsize=(size,size),dpi=110); ax=fig.add_subplot(111,projection="3d")
    allv=[]
    for m,col in meshes:
        tris=m.triangles; c=shade(m,base=col)
        pc=Poly3DCollection(tris,facecolors=c,edgecolors="none"); ax.add_collection3d(pc); allv.append(m.vertices)
    V=np.vstack(allv); mn,mx=V.min(0),V.max(0); ctr=(mn+mx)/2; r=(mx-mn).max()/2
    ax.set_xlim(ctr[0]-r,ctr[0]+r);ax.set_ylim(ctr[1]-r,ctr[1]+r);ax.set_zlim(ctr[2]-r,ctr[2]+r)
    ax.set_box_aspect((1,1,1)); ax.view_init(elev=elev,azim=azim); ax.set_axis_off(); ax.set_title(title,fontsize=9)
    fig.savefig(fn,bbox_inches="tight"); plt.close(fig)
def step_mesh(solids, tol=0.15):
    ms=[]
    for s in solids:
        v,t=s.tessellate(tol,0.3)
        ms.append(trimesh.Trimesh([(p.x,p.y,p.z) for p in v],t))
    return trimesh.util.concatenate(ms)
